/**
 * Comment-tolerant JSON parser for official Mojang Bedrock Edition files.
 * Some vanilla `.animation.json` files (e.g. humanoid, player, player_firstperson, bee)
 * contain `//` line comments or `/* ... *\/` block comments that break strict JSON.parse.
 */

export function stripJsonComments(input) {
  const s = String(input).replace(/^\uFEFF/, '');
  let out = '';
  let i = 0;
  let inString = false;
  let escaped = false;

  while (i < s.length) {
    const ch = s[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === '/' && s[i + 1] === '/') {
      i += 2;
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && s[i + 1] === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) {
        if (s[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

export function parseJSONWithComments(text) {
  const stripped = stripJsonComments(text);
  // Also tolerate harmless trailing commas before `}` or `]` outside strings (matches Blockbench autoParseJSON)
  let clean = '';
  let i = 0;
  let inString = false;
  let escaped = false;
  while (i < stripped.length) {
    const ch = stripped[i];
    if (inString) {
      clean += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      clean += ch;
      i++;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < stripped.length && stripped[j] <= ' ') j++;
      if (stripped[j] === '}' || stripped[j] === ']') {
        i++;
        continue;
      }
    }
    clean += ch;
    i++;
  }
  return JSON.parse(clean);
}
