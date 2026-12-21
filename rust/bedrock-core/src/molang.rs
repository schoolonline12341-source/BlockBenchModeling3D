//! Fast recursive-descent Molang expression evaluator (zero external crates).

use std::collections::HashMap;

const DEG2RAD: f64 = std::f64::consts::PI / 180.0;

#[derive(Debug, Clone)]
enum Tok {
    Num(f64),
    Ident(String),
    Op(String),
    Eof,
}

fn tokenize(src: &str) -> Result<Vec<Tok>, String> {
    let bytes = src.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    while i < bytes.len() {
        let b = bytes[i];
        if b <= b' ' {
            i += 1;
            continue;
        }
        if b.is_ascii_digit() || (b == b'.' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit()) {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
                i += 1;
            }
            let n = src[start..i].parse::<f64>().map_err(|_| "Bad number".to_string())?;
            out.push(Tok::Num(n));
            continue;
        }
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'.') {
                i += 1;
            }
            out.push(Tok::Ident(src[start..i].to_ascii_lowercase()));
            continue;
        }
        let two = if i + 1 < bytes.len() { &src[i..i + 2] } else { "" };
        if matches!(two, "==" | "!=" | "<=" | ">=" | "&&" | "||") {
            out.push(Tok::Op(two.to_string()));
            i += 2;
            continue;
        }
        if "+-*/%()?,:!<>;".contains(b as char) {
            out.push(Tok::Op((b as char).to_string()));
            i += 1;
            continue;
        }
        return Err(format!("Unexpected char '{}' at {i}", b as char));
    }
    out.push(Tok::Eof);
    Ok(out)
}

fn canon(name: &str) -> String {
    if let Some((ns, rest)) = name.split_once('.') {
        let full = match ns {
            "q" | "query" => "query",
            "v" | "variable" => "variable",
            "t" | "temp" => "temp",
            "c" | "context" => "context",
            "math" => "math",
            other => other,
        };
        format!("{full}.{rest}")
    } else {
        name.to_string()
    }
}

pub fn eval(expr: &str, env: &HashMap<String, f64>) -> Result<f64, String> {
    let toks = tokenize(expr)?;
    let mut p = Parser { toks, pos: 0, env };
    let mut last = 0.0;
    while !matches!(p.peek(), Tok::Eof) {
        if p.eat_op(";") {
            continue;
        }
        last = p.parse_ternary(0)?;
        while p.eat_op(";") {}
    }
    Ok(last)
}

struct Parser<'a> {
    toks: Vec<Tok>,
    pos: usize,
    env: &'a HashMap<String, f64>,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> &Tok {
        self.toks.get(self.pos).unwrap_or(&Tok::Eof)
    }

    fn eat_op(&mut self, op: &str) -> bool {
        if let Tok::Op(s) = self.peek() {
            if s == op {
                self.pos += 1;
                return true;
            }
        }
        false
    }

    fn parse_ternary(&mut self, depth: usize) -> Result<f64, String> {
        if depth > 48 {
            return Err("Recursion limit exceeded".to_string());
        }
        let cond = self.parse_or(depth + 1)?;
        if self.eat_op("?") {
            let a = self.parse_ternary(depth + 1)?;
            let b = if self.eat_op(":") { self.parse_ternary(depth + 1)? } else { 0.0 };
            return Ok(if cond != 0.0 { a } else { b });
        }
        Ok(cond)
    }

    fn parse_or(&mut self, depth: usize) -> Result<f64, String> {
        let mut lhs = self.parse_and(depth + 1)?;
        while self.eat_op("||") {
            let rhs = self.parse_and(depth + 1)?;
            lhs = if lhs != 0.0 || rhs != 0.0 { 1.0 } else { 0.0 };
        }
        Ok(lhs)
    }

    fn parse_and(&mut self, depth: usize) -> Result<f64, String> {
        let mut lhs = self.parse_cmp(depth + 1)?;
        while self.eat_op("&&") {
            let rhs = self.parse_cmp(depth + 1)?;
            lhs = if lhs != 0.0 && rhs != 0.0 { 1.0 } else { 0.0 };
        }
        Ok(lhs)
    }

    fn parse_cmp(&mut self, depth: usize) -> Result<f64, String> {
        let mut lhs = self.parse_add(depth + 1)?;
        loop {
            if self.eat_op("==") {
                let rhs = self.parse_add(depth + 1)?;
                lhs = if (lhs - rhs).abs() < 1e-12 { 1.0 } else { 0.0 };
            } else if self.eat_op("!=") {
                let rhs = self.parse_add(depth + 1)?;
                lhs = if (lhs - rhs).abs() >= 1e-12 { 1.0 } else { 0.0 };
            } else if self.eat_op("<=") {
                let rhs = self.parse_add(depth + 1)?;
                lhs = if lhs <= rhs { 1.0 } else { 0.0 };
            } else if self.eat_op(">=") {
                let rhs = self.parse_add(depth + 1)?;
                lhs = if lhs >= rhs { 1.0 } else { 0.0 };
            } else if self.eat_op("<") {
                let rhs = self.parse_add(depth + 1)?;
                lhs = if lhs < rhs { 1.0 } else { 0.0 };
            } else if self.eat_op(">") {
                let rhs = self.parse_add(depth + 1)?;
                lhs = if lhs > rhs { 1.0 } else { 0.0 };
            } else {
                break;
            }
        }
        Ok(lhs)
    }

    fn parse_add(&mut self, depth: usize) -> Result<f64, String> {
        let mut lhs = self.parse_mul(depth + 1)?;
        loop {
            if self.eat_op("+") {
                lhs += self.parse_mul(depth + 1)?;
            } else if self.eat_op("-") {
                lhs -= self.parse_mul(depth + 1)?;
            } else {
                break;
            }
        }
        Ok(lhs)
    }

    fn parse_mul(&mut self, depth: usize) -> Result<f64, String> {
        let mut lhs = self.parse_unary(depth + 1)?;
        loop {
            if self.eat_op("*") {
                lhs *= self.parse_unary(depth + 1)?;
            } else if self.eat_op("/") {
                let rhs = self.parse_unary(depth + 1)?;
                lhs = if rhs == 0.0 { 0.0 } else { lhs / rhs };
            } else if self.eat_op("%") {
                let rhs = self.parse_unary(depth + 1)?;
                lhs = if rhs == 0.0 { 0.0 } else { lhs % rhs };
            } else {
                break;
            }
        }
        Ok(lhs)
    }

    fn parse_unary(&mut self, depth: usize) -> Result<f64, String> {
        if self.eat_op("-") {
            return Ok(-self.parse_unary(depth + 1)?);
        }
        if self.eat_op("+") {
            return self.parse_unary(depth + 1);
        }
        if self.eat_op("!") {
            return Ok(if self.parse_unary(depth + 1)? == 0.0 { 1.0 } else { 0.0 });
        }
        self.parse_primary(depth + 1)
    }

    fn parse_primary(&mut self, depth: usize) -> Result<f64, String> {
        if depth > 48 {
            return Err("Recursion limit exceeded".to_string());
        }
        match self.peek().clone() {
            Tok::Num(n) => {
                self.pos += 1;
                Ok(n)
            }
            Tok::Op(ref s) if s == "(" => {
                self.pos += 1;
                let v = self.parse_ternary(depth + 1)?;
                if !self.eat_op(")") {
                    return Err("Expected ')'".to_string());
                }
                Ok(v)
            }
            Tok::Ident(raw) => {
                self.pos += 1;
                let name = canon(&raw);
                if self.eat_op("(") {
                    let mut args = Vec::new();
                    if !self.eat_op(")") {
                        loop {
                            args.push(self.parse_ternary(depth + 1)?);
                            if !self.eat_op(",") {
                                break;
                            }
                        }
                        if !self.eat_op(")") {
                            return Err(format!("Expected ')' after {name}"));
                        }
                    }
                    let a0 = args.first().copied().unwrap_or(0.0);
                    let a1 = args.get(1).copied().unwrap_or(0.0);
                    let a2 = args.get(2).copied().unwrap_or(0.0);
                    match name.as_str() {
                        "math.sin" => Ok((a0 * DEG2RAD).sin()),
                        "math.cos" => Ok((a0 * DEG2RAD).cos()),
                        "math.tan" => Ok((a0 * DEG2RAD).tan()),
                        "math.abs" => Ok(a0.abs()),
                        "math.floor" => Ok(a0.floor()),
                        "math.ceil" => Ok(a0.ceil()),
                        "math.round" => Ok(a0.round()),
                        "math.sqrt" => Ok(if a0 >= 0.0 { a0.sqrt() } else { 0.0 }),
                        "math.pow" => Ok(a0.powf(a1)),
                        "math.min" => Ok(a0.min(a1)),
                        "math.max" => Ok(a0.max(a1)),
                        "math.clamp" => Ok(a0.max(a1).min(a2)),
                        "math.lerp" => Ok(a0 + (a1 - a0) * a2),
                        _ => Err(format!("Unsupported Molang function '{name}'")),
                    }
                } else if name == "math.pi" {
                    Ok(std::f64::consts::PI)
                } else {
                    Ok(*self.env.get(&name).unwrap_or(&0.0))
                }
            }
            _ => Err("Unexpected token in Molang expression".to_string()),
        }
    }
}
