/**
 * Safe, zero-eval recursive-descent Molang parser, validator, evaluator, and sign inverter.
 * Supports Bedrock Edition Molang expressions: literals, q./v./t./c. namespaces, math.* (degrees!),
 * ternary (? :), nullish (??), logical/comparison/arithmetic ops, multi-statement blocks & return.
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const MAX_TOKENS = 2048;
const MAX_DEPTH = 128;
const MAX_STEPS = 4096;

function tokenize(source) {
  const s = String(source);
  const tokens = [];
  let i = 0;

  while (i < s.length) {
    if (tokens.length > MAX_TOKENS) {
      throw new Error('Molang expression exceeds token limit');
    }
    const ch = s[i];
    if (ch <= ' ') {
      i++;
      continue;
    }
    // Single-quoted string literal
    if (ch === "'") {
      let j = i + 1;
      let val = '';
      while (j < s.length && s[j] !== "'") {
        val += s[j++];
      }
      if (j >= s.length) throw new Error(`Unterminated string literal at offset ${i}`);
      tokens.push({ type: 'string', value: val, pos: i });
      i = j + 1;
      continue;
    }
    // Number literal
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < s.length && s[i + 1] >= '0' && s[i + 1] <= '9')) {
      let j = i;
      while (j < s.length && ((s[j] >= '0' && s[j] <= '9') || s[j] === '.')) j++;
      if (j < s.length && (s[j] === 'e' || s[j] === 'E')) {
        j++;
        if (j < s.length && (s[j] === '+' || s[j] === '-')) j++;
        while (j < s.length && s[j] >= '0' && s[j] <= '9') j++;
      }
      const numStr = s.slice(i, j);
      // Tolerate Java/C-style float suffixes found in vanilla animations (e.g. `bat`, `ravager`, `strider`: `180.0f`)
      if (j < s.length && (s[j] === 'f' || s[j] === 'F')) {
        const nextCh = s[j + 1];
        if (!nextCh || !((nextCh >= 'a' && nextCh <= 'z') || (nextCh >= 'A' && nextCh <= 'Z') || (nextCh >= '0' && nextCh <= '9') || nextCh === '_')) {
          j++;
        }
      }
      const num = Number(numStr);
      if (!Number.isFinite(num)) throw new Error(`Invalid number literal at offset ${i}`);
      tokens.push({ type: 'number', value: num, pos: i });
      i = j;
      continue;
    }
    // Identifier / namespaced symbol (supports dots and underscores)
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      let j = i;
      while (j < s.length && (
        (s[j] >= 'a' && s[j] <= 'z') ||
        (s[j] >= 'A' && s[j] <= 'Z') ||
        (s[j] >= '0' && s[j] <= '9') ||
        s[j] === '_' || s[j] === '.'
      )) j++;
      const word = s.slice(i, j);
      const lower = word.toLowerCase();
      if (lower === 'true') tokens.push({ type: 'number', value: 1, pos: i });
      else if (lower === 'false') tokens.push({ type: 'number', value: 0, pos: i });
      else if (lower === 'return') tokens.push({ type: 'kw', value: 'return', pos: i });
      else tokens.push({ type: 'ident', value: lower, pos: i });
      i = j;
      continue;
    }
    // Two-character operators
    const two = s.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||', '??', '->'].includes(two)) {
      tokens.push({ type: 'op', value: two, pos: i });
      i += 2;
      continue;
    }
    // Single-character punctuation/operators
    if ('+-*/%()?,:;!=<>{}'.includes(ch)) {
      tokens.push({ type: 'op', value: ch, pos: i });
      i++;
      continue;
    }
    throw new Error(`Unexpected character '${ch}' at offset ${i}`);
  }
  tokens.push({ type: 'eof', value: '', pos: s.length });
  return tokens;
}

const NAMESPACE_ALIASES = {
  q: 'query',
  query: 'query',
  v: 'variable',
  variable: 'variable',
  t: 'temp',
  temp: 'temp',
  c: 'context',
  context: 'context',
  math: 'math',
};

function canonicalName(name) {
  const dot = name.indexOf('.');
  if (dot === -1) return name;
  const prefix = name.slice(0, dot);
  const rest = name.slice(dot + 1);
  return `${NAMESPACE_ALIASES[prefix] || prefix}.${rest}`;
}

export function parseMolang(source) {
  const tokens = tokenize(source);
  let pos = 0;

  function peek(offset = 0) {
    return tokens[Math.min(tokens.length - 1, pos + offset)];
  }
  function next() {
    return tokens[pos++];
  }
  function matchOp(op) {
    const t = peek();
    if (t.type === 'op' && t.value === op) {
      pos++;
      return true;
    }
    return false;
  }

  function parseProgram() {
    const stmts = [];
    while (peek().type !== 'eof') {
      if (matchOp(';')) continue;
      stmts.push(parseStatement(0));
      while (matchOp(';')) { /* consume trailing semicolons */ }
    }
    return { type: 'program', stmts };
  }

  function parseStatement(depth) {
    if (depth > MAX_DEPTH) throw new Error('Molang recursion depth exceeded');
    if (peek().type === 'kw' && peek().value === 'return') {
      next();
      return { type: 'return', expr: parseAssign(depth + 1) };
    }
    return parseAssign(depth);
  }

  function parseAssign(depth) {
    if (peek().type === 'ident' && peek(1).type === 'op' && peek(1).value === '=') {
      const name = canonicalName(next().value);
      next(); // '='
      return { type: 'assign', name, expr: parseAssign(depth + 1) };
    }
    return parseTernary(depth);
  }

  function parseTernary(depth) {
    if (depth > MAX_DEPTH) throw new Error('Molang recursion depth exceeded');
    const cond = parseNullish(depth);
    if (matchOp('?')) {
      const consequent = parseTernary(depth + 1);
      if (matchOp(':')) {
        const alternate = parseTernary(depth + 1);
        return { type: 'ternary', cond, consequent, alternate };
      }
      return { type: 'ternary', cond, consequent, alternate: { type: 'number', value: 0 } };
    }
    return cond;
  }

  function parseNullish(depth) {
    let left = parseOr(depth);
    while (matchOp('??')) {
      left = { type: 'binary', op: '??', left, right: parseOr(depth) };
    }
    return left;
  }

  function parseOr(depth) {
    let left = parseAnd(depth);
    while (matchOp('||')) {
      left = { type: 'binary', op: '||', left, right: parseAnd(depth) };
    }
    return left;
  }

  function parseAnd(depth) {
    let left = parseEquality(depth);
    while (matchOp('&&')) {
      left = { type: 'binary', op: '&&', left, right: parseEquality(depth) };
    }
    return left;
  }

  function parseEquality(depth) {
    let left = parseRelational(depth);
    while (peek().type === 'op' && (peek().value === '==' || peek().value === '!=')) {
      const op = next().value;
      left = { type: 'binary', op, left, right: parseRelational(depth) };
    }
    return left;
  }

  function parseRelational(depth) {
    let left = parseAdditive(depth);
    while (peek().type === 'op' && ['<', '<=', '>', '>='].includes(peek().value)) {
      const op = next().value;
      left = { type: 'binary', op, left, right: parseAdditive(depth) };
    }
    return left;
  }

  function parseAdditive(depth) {
    let left = parseMultiplicative(depth);
    while (peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = next().value;
      left = { type: 'binary', op, left, right: parseMultiplicative(depth) };
    }
    return left;
  }

  function parseMultiplicative(depth) {
    let left = parseUnary(depth);
    while (peek().type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = next().value;
      left = { type: 'binary', op, left, right: parseUnary(depth) };
    }
    return left;
  }

  function parseUnary(depth) {
    if (depth > MAX_DEPTH) throw new Error('Molang recursion depth exceeded');
    if (peek().type === 'op' && ['-', '+', '!'].includes(peek().value)) {
      const op = next().value;
      return { type: 'unary', op, expr: parseUnary(depth + 1) };
    }
    return parsePrimary(depth);
  }

  function parsePrimary(depth) {
    if (depth > MAX_DEPTH) throw new Error('Molang recursion depth exceeded');
    const t = peek();
    if (t.type === 'number') {
      next();
      return { type: 'number', value: t.value };
    }
    if (t.type === 'string') {
      next();
      return { type: 'string', value: t.value };
    }
    if (matchOp('(')) {
      const expr = parseTernary(depth + 1);
      if (!matchOp(')')) throw new Error(`Expected ')' at offset ${peek().pos}`);
      return expr;
    }
    if (t.type === 'ident') {
      next();
      const name = canonicalName(t.value);
      if (matchOp('(')) {
        const args = [];
        if (!matchOp(')')) {
          do {
            args.push(parseTernary(depth + 1));
          } while (matchOp(','));
          if (!matchOp(')')) throw new Error(`Expected ')' in call to ${name}`);
        }
        return { type: 'call', name, args };
      }
      // Support Bedrock struct arrow operator (e.g. `c.owning_entity->v.foo` or `c.owning_entity->q.is_tamed`)
      if (matchOp('->')) {
        const rhs = parsePrimary(depth + 1);
        return { type: 'arrow', object: name, member: rhs };
      }
      return { type: 'symbol', name };
    }
    throw new Error(`Unexpected token '${t.value || t.type}' at offset ${t.pos}`);
  }

  return parseProgram();
}

function deterministicHash(seed) {
  let x = (Math.floor(seed * 2654435761) ^ 0x9e3779b9) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

const unitT = (t) => Math.max(0, Math.min(1, Number(t) || 0));
const easeLerp = (fn) => ([a = 0, b = 1, t = 0]) => {
  const u = unitT(t);
  const va = Number(a) || 0;
  const vb = Number(b) || 0;
  return va + (vb - va) * fn(u);
};
const easeInOutBackFn = (u) => {
  const c1 = 1.70158;
  const c2 = c1 * 1.525;
  return u < 0.5
    ? (Math.pow(2 * u, 2) * ((c2 + 1) * 2 * u - c2)) / 2
    : (Math.pow(2 * u - 2, 2) * ((c2 + 1) * (u * 2 - 2) + c2) + 2) / 2;
};
const easeInOutElasticFn = (u) => {
  if (u === 0 || u === 1) return u;
  const c5 = (2 * Math.PI) / 4.5;
  return u < 0.5
    ? -(Math.pow(2, 20 * u - 10) * Math.sin((20 * u - 11.125) * c5)) / 2
    : (Math.pow(2, -20 * u + 10) * Math.sin((20 * u - 11.125) * c5)) / 2 + 1;
};

const MATH_FUNCS = {
  'math.abs': ([a = 0]) => Math.abs(a),
  'math.acos': ([a = 0]) => Math.acos(Math.max(-1, Math.min(1, a))) * RAD2DEG,
  'math.asin': ([a = 0]) => Math.asin(Math.max(-1, Math.min(1, a))) * RAD2DEG,
  'math.atan': ([a = 0]) => Math.atan(a) * RAD2DEG,
  'math.atan2': ([y = 0, x = 0]) => Math.atan2(y, x) * RAD2DEG,
  'math.ceil': ([a = 0]) => Math.ceil(a),
  'math.clamp': ([v = 0, lo = 0, hi = 1]) => Math.max(lo, Math.min(hi, v)),
  'math.copy_sign': ([a = 0, b = 1]) => (b < 0 ? -Math.abs(a) : Math.abs(a)),
  'math.cos': ([deg = 0]) => Math.cos(deg * DEG2RAD),
  'math.die_roll': ([num = 1, lo = 0, hi = 1], ctx) => {
    let sum = 0;
    const count = Math.min(100, Math.max(0, Math.floor(num)));
    for (let i = 0; i < count; i++) sum += lo + ctx.rand() * (hi - lo);
    return sum;
  },
  'math.die_roll_integer': ([num = 1, lo = 0, hi = 1], ctx) => {
    let sum = 0;
    const count = Math.min(100, Math.max(0, Math.floor(num)));
    for (let i = 0; i < count; i++) sum += Math.floor(lo + ctx.rand() * (hi - lo + 1));
    return sum;
  },
  'math.ease_in_circ': easeLerp((u) => 1 - Math.sqrt(Math.max(0, 1 - u * u))),
  'math.ease_in_out_back': easeLerp(easeInOutBackFn),
  'math.ease_in_out_elastic': easeLerp(easeInOutElasticFn),
  'math.ease_in_out_expo': easeLerp((u) => (u === 0 ? 0 : (u === 1 ? 1 : (u < 0.5 ? Math.pow(2, 20 * u - 10) / 2 : (2 - Math.pow(2, -20 * u + 10)) / 2)))),
  'math.ease_in_out_sine': easeLerp((u) => 0.5 * (1 - Math.cos(Math.PI * u))),
  'math.ease_in_quad': easeLerp((u) => u * u),
  'math.ease_out_circ': easeLerp((u) => Math.sqrt(Math.max(0, 1 - (u - 1) * (u - 1)))),
  'math.exp': ([a = 0]) => Math.exp(a),
  'math.floor': ([a = 0]) => Math.floor(a),
  'math.hermite_blend': ([t = 0]) => 3 * t * t - 2 * t * t * t,
  'math.inverse_lerp': ([a = 0, b = 1, v = 0]) => (b === a ? 0 : (v - a) / (b - a)),
  'math.lerp': ([a = 0, b = 0, t = 0]) => a + (b - a) * t,
  'math.lerprotate': ([a = 0, b = 0, t = 0]) => {
    const diff = ((((b - a) % 360) + 540) % 360) - 180;
    return a + diff * t;
  },
  'math.ln': ([a = 1]) => (a > 0 ? Math.log(a) : 0),
  'math.max': ([a = 0, b = 0]) => Math.max(a, b),
  'math.min': ([a = 0, b = 0]) => Math.min(a, b),
  'math.min_angle': ([a = 0]) => ((((a % 360) + 540) % 360) - 180),
  'math.mod': ([a = 0, b = 1]) => (b === 0 ? 0 : a % b),
  'math.pi': () => Math.PI,
  'math.pow': ([a = 0, b = 1]) => Math.pow(a, b),
  'math.random': ([lo = 0, hi = 1], ctx) => lo + ctx.rand() * (hi - lo),
  'math.random_integer': ([lo = 0, hi = 1], ctx) => Math.floor(lo + ctx.rand() * (hi - lo + 1)),
  'math.round': ([a = 0]) => Math.round(a),
  'math.sign': ([a = 0]) => (a > 0 ? 1 : (a < 0 ? -1 : 0)),
  'math.sin': ([deg = 0]) => Math.sin(deg * DEG2RAD),
  'math.sqrt': ([a = 0]) => (a >= 0 ? Math.sqrt(a) : 0),
  'math.tan': ([deg = 0]) => Math.tan(deg * DEG2RAD),
  'math.triangle_wave': ([x = 0, wavelength = 1]) => {
    const w = wavelength || 1;
    const p = ((((x / w) + 0.75) % 1) + 1) % 1;
    return Math.abs(p - 0.5) * 4 - 1;
  },
  'math.trunc': ([a = 0]) => Math.trunc(a),
};

function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return Number(v) || 0;
}

/**
 * Internal evaluator returning `{ value, vars, temps, error }`.
 * When `catchStmtErrors` is true, earlier statement assignments are preserved if a later statement throws.
 */
function evalMolangScope(expr, env = {}, catchStmtErrors = false) {
  if (typeof expr === 'number') return { value: Number.isFinite(expr) ? expr : 0, vars: {}, temps: {}, error: null };
  if (typeof expr !== 'string') return { value: 0, vars: {}, temps: {}, error: null };
  const trimmed = expr.trim();
  if (!trimmed) return { value: 0, vars: {}, temps: {}, error: null };
  const quickNum = Number(trimmed);
  if (Number.isFinite(quickNum)) return { value: quickNum, vars: {}, temps: {}, error: null };

  let ast;
  try {
    ast = parseMolang(trimmed);
  } catch (err) {
    if (catchStmtErrors) return { value: 0, vars: {}, temps: {}, error: err?.message || String(err) };
    throw err;
  }
  const vars = Object.create(null);
  const temps = Object.create(null);
  const queries = Object.create(null);
  const contexts = Object.create(null);

  for (const [k, v] of Object.entries(env.variable || env.v || {})) vars[k.toLowerCase()] = v;
  for (const [k, v] of Object.entries(env.temp || env.t || {})) temps[k.toLowerCase()] = v;
  for (const [k, v] of Object.entries(env.query || env.q || {})) queries[k.toLowerCase()] = v;
  for (const [k, v] of Object.entries(env.context || env.c || {})) contexts[k.toLowerCase()] = v;
  if (env.anim_time !== undefined) queries.anim_time = env.anim_time;
  if (env.life_time !== undefined) queries.life_time = env.life_time;
  if (env.ground_speed !== undefined) queries.ground_speed = env.ground_speed;
  if (env.modified_distance_moved !== undefined) queries.modified_distance_moved = env.modified_distance_moved;
  if (env.modified_move_speed !== undefined) queries.modified_move_speed = env.modified_move_speed;
  if (env.head_y_rotation !== undefined) queries.head_y_rotation = env.head_y_rotation;
  if (env.head_x_rotation !== undefined) queries.head_x_rotation = env.head_x_rotation;

  let seed = Number(env.seed ?? 1);
  let steps = 0;
  const ctx = {
    rand() {
      seed += 1;
      return deterministicHash(seed);
    },
  };

  function getSymbol(name) {
    if (name === 'math.pi') return Math.PI;
    if (name === 'this') return env.this ?? env.thisValue ?? env.this_value ?? 0;
    const dot = name.indexOf('.');
    if (dot === -1) return 0;
    const ns = name.slice(0, dot);
    const key = name.slice(dot + 1);
    if (ns === 'query') return queries[key] ?? 0;
    if (ns === 'variable') return vars[key] ?? 0;
    if (ns === 'temp') return temps[key] ?? 0;
    if (ns === 'context') return contexts[key] ?? 0;
    return 0;
  }

  function setSymbol(name, val) {
    const dot = name.indexOf('.');
    if (dot === -1) return val;
    const ns = name.slice(0, dot);
    const key = name.slice(dot + 1);
    if (ns === 'variable') vars[key] = val;
    else if (ns === 'temp') temps[key] = val;
    return val;
  }

  function run(node) {
    if (++steps > MAX_STEPS) throw new Error('Molang evaluation step budget exceeded');
    switch (node.type) {
      case 'number':
        return node.value;
      case 'string':
        return node.value;
      case 'symbol':
        return getSymbol(node.name);
      case 'unary': {
        const v = toNum(run(node.expr));
        if (node.op === '-') return -v;
        if (node.op === '+') return +v;
        if (node.op === '!') return v ? 0 : 1;
        return 0;
      }
      case 'binary': {
        if (node.op === '??') {
          const lv = run(node.left);
          return (lv !== undefined && lv !== null && lv !== 0) ? lv : run(node.right);
        }
        if (node.op === '&&') return (toNum(run(node.left)) && toNum(run(node.right))) ? 1 : 0;
        if (node.op === '||') return (toNum(run(node.left)) || toNum(run(node.right))) ? 1 : 0;
        const l = run(node.left);
        const r = run(node.right);
        if (node.op === '==') return l === r ? 1 : 0;
        if (node.op === '!=') return l !== r ? 1 : 0;
        const ln = toNum(l);
        const rn = toNum(r);
        switch (node.op) {
          case '+': return ln + rn;
          case '-': return ln - rn;
          case '*': return ln * rn;
          case '/': return rn === 0 ? 0 : ln / rn;
          case '%': return rn === 0 ? 0 : ln % rn;
          case '<': return ln < rn ? 1 : 0;
          case '<=': return ln <= rn ? 1 : 0;
          case '>': return ln > rn ? 1 : 0;
          case '>=': return ln >= rn ? 1 : 0;
          default: return 0;
        }
      }
      case 'ternary':
        return toNum(run(node.cond)) ? run(node.consequent) : run(node.alternate);
      case 'assign':
        return setSymbol(node.name, run(node.expr));
      case 'call': {
        const args = node.args.map((a) => toNum(run(a)));
        const fn = MATH_FUNCS[node.name];
        if (fn) return fn(args, ctx);
        // Allow user-provided query functions
        if (node.name.startsWith('query.')) {
          const qk = node.name.slice(6);
          const qv = queries[qk];
          if (typeof qv === 'function') return toNum(qv(...args));
          return toNum(qv);
        }
        throw new Error(`Unknown Molang function '${node.name}'`);
      }
      case 'arrow': {
        // Struct/entity arrow operator (e.g. `c.owning_entity->v.foo`): check nested object in env or return 0
        const dot = node.object.indexOf('.');
        const ns = dot === -1 ? '' : node.object.slice(0, dot);
        const key = dot === -1 ? node.object : node.object.slice(dot + 1);
        const bag = ns === 'context' ? contexts : (ns === 'variable' ? vars : (ns === 'query' ? queries : null));
        const target = bag?.[key];
        if (target && typeof target === 'object' && node.member?.type === 'symbol') {
          const md = node.member.name.indexOf('.');
          const mKey = md === -1 ? node.member.name : node.member.name.slice(md + 1);
          return target[mKey] ?? target[node.member.name] ?? 0;
        }
        return 0;
      }
      case 'return':
        return { __return: true, value: run(node.expr) };
      default:
        return 0;
    }
  }

  let last = 0;
  for (const stmt of ast.stmts) {
    let res;
    if (catchStmtErrors) {
      try {
        res = run(stmt);
      } catch (err) {
        return {
          value: typeof last === 'string' ? last : toNum(last),
          vars: { ...vars },
          temps: { ...temps },
          error: err?.message || String(err),
        };
      }
    } else {
      res = run(stmt);
    }
    if (res && typeof res === 'object' && res.__return) {
      return {
        value: typeof res.value === 'string' ? res.value : toNum(res.value),
        vars: { ...vars },
        temps: { ...temps },
        error: null,
      };
    }
    last = res;
  }
  return {
    value: typeof last === 'string' ? last : toNum(last),
    vars: { ...vars },
    temps: { ...temps },
    error: null,
  };
}

/**
 * Evaluate a Molang number or string expression against optional bindings.
 */
export function evalMolang(expr, env = {}) {
  return evalMolangScope(expr, env, false).value;
}

function splitTopLevelStatements(src) {
  const parts = [];
  let cur = '';
  let depth = 0;
  let inQuote = false;
  let escaped = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuote) {
      cur += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === "'") inQuote = false;
      continue;
    }
    if (ch === "'") {
      inQuote = true;
      cur += ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}' && depth > 0) depth--;
    if (ch === ';' && depth === 0) {
      const t = cur.trim();
      if (t) parts.push(t);
      cur = '';
      continue;
    }
    cur += ch;
  }
  const tail = cur.trim();
  if (tail) parts.push(tail);
  return parts;
}

function copyLowerKeys(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) out[k.toLowerCase()] = v;
  return out;
}

/**
 * Evaluate a multi-statement Molang script (string or string[]) non-throwingly,
 * chunking statements to stay under MAX_TOKENS and carrying `variable` / `temp` forward.
 */
export function evalMolangScript(script, env = {}) {
  const src = Array.isArray(script)
    ? script.filter((s) => s !== null && s !== undefined).map(String).join(' ')
    : String(script ?? '');
  const parts = splitTopLevelStatements(src);
  let vars = copyLowerKeys(env.variable || env.v || {});
  let temps = copyLowerKeys(env.temp || env.t || {});
  let lastVal = 0;
  let firstErr = null;
  for (let i = 0; i < parts.length; i += 25) {
    const chunk = parts.slice(i, i + 25).join('; ');
    const r = evalMolangScope(chunk, { ...env, variable: vars, temp: temps }, true);
    vars = { ...vars, ...copyLowerKeys(r.vars) };
    temps = { ...temps, ...copyLowerKeys(r.temps) };
    lastVal = r.value;
    if (r.error && !firstErr) firstErr = r.error;
  }
  return { ok: !firstErr, value: lastVal, variable: vars, temp: temps, error: firstErr };
}

/**
 * Check Molang expression syntax without executing it.
 */
export function validateMolang(expr) {
  if (typeof expr === 'number') {
    return Number.isFinite(expr)
      ? { ok: true, symbols: [], unknown_math_functions: [], unknown_calls: [], unknown_namespaces: [] }
      : { ok: false, error: 'Non-finite number' };
  }
  if (typeof expr !== 'string') {
    return { ok: false, error: `Expected number or string, got ${typeof expr}` };
  }
  const trimmed = expr.trim();
  if (!trimmed) return { ok: true, symbols: [], unknown_math_functions: [], unknown_calls: [], unknown_namespaces: [] };
  const validNs = new Set(['query', 'variable', 'temp', 'context', 'math']);
  try {
    const ast = parseMolang(trimmed);
    const symbols = new Set();
    const unknownFuncs = [];
    const unknownCalls = [];
    const unknownNamespaces = new Set();
    function checkNs(name) {
      const dot = name.indexOf('.');
      if (dot === -1) return;
      const ns = name.slice(0, dot);
      if (!validNs.has(ns)) unknownNamespaces.add(ns);
    }
    function walk(n) {
      if (!n || typeof n !== 'object') return;
      if (n.type === 'symbol') {
        symbols.add(n.name);
        checkNs(n.name);
      }
      if (n.type === 'arrow') {
        checkNs(n.object);
        walk(n.member);
        return;
      }
      if (n.type === 'call') {
        symbols.add(n.name);
        checkNs(n.name);
        if (n.name.startsWith('math.') && !MATH_FUNCS[n.name]) {
          unknownFuncs.push(n.name);
        } else if (!n.name.startsWith('math.') && !n.name.startsWith('query.')) {
          unknownCalls.push(n.name);
        }
        n.args.forEach(walk);
      }
      if (n.stmts) n.stmts.forEach(walk);
      if (n.expr) walk(n.expr);
      if (n.left) walk(n.left);
      if (n.right) walk(n.right);
      if (n.cond) walk(n.cond);
      if (n.consequent) walk(n.consequent);
      if (n.alternate) walk(n.alternate);
    }
    walk(ast);
    return {
      ok: true,
      symbols: [...symbols].sort(),
      unknown_math_functions: unknownFuncs,
      unknown_calls: unknownCalls,
      unknown_namespaces: [...unknownNamespaces].sort(),
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Invert a numeric value or Molang expression for Bedrock X/Y axis animation negation.
 */
export function invertMolang(val) {
  if (typeof val === 'number') {
    return val === 0 ? 0 : -val;
  }
  const str = String(val).trim();
  if (!str) return 0;
  const num = Number(str);
  if (Number.isFinite(num)) {
    return num === 0 ? 0 : -num;
  }
  if (str.startsWith('-(') && str.endsWith(')')) {
    return str.slice(2, -1);
  }
  if (/^-[a-zA-Z0-9_.]+$/.test(str)) {
    return str.slice(1);
  }
  if (/^[a-zA-Z0-9_.]+$/.test(str)) {
    return `-${str}`;
  }
  return `-(${str})`;
}
