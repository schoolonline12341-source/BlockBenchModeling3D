//! bedrock-core CLI accelerator: reads JSON from stdin, writes JSON result to stdout.
//! Zero external crates (pure Rust 2021 std).

mod bedrock;
mod json;
mod math;
mod molang;
mod render;
mod uv;

use std::collections::{BTreeMap, HashMap};
use std::io::{self, Read};

use bedrock::{calculate_visible_box, parse_bedrock_geo, triangulate_model, validate_model};
use json::Value;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let cmd = args.get(1).map(|s| s.as_str()).unwrap_or("help");

    let mut input = String::new();
    if cmd != "help" {
        if let Err(e) = io::stdin().read_to_string(&mut input) {
            eprintln!("stdin error: {e}");
            std::process::exit(1);
        }
    }

    let result = match cmd {
        "visible-box" => json::parse(&input)
            .and_then(|v| parse_bedrock_geo(&v))
            .map(|m| {
                let vb = calculate_visible_box(&m);
                Value::Array(vec![Value::Number(vb[0]), Value::Number(vb[1]), Value::Number(vb[2])])
            }),
        "validate" => json::parse(&input)
            .and_then(|v| parse_bedrock_geo(&v))
            .map(|m| validate_model(&m)),
        "pack-uv" => json::parse(&input)
            .and_then(|v| parse_bedrock_geo(&v))
            .and_then(|m| uv::pack_box_uv(&m, 0)),
        "triangulate" => json::parse(&input)
            .and_then(|v| parse_bedrock_geo(&v))
            .map(|m| {
                let tris = triangulate_model(&m);
                let mut out = BTreeMap::new();
                out.insert("triangles".to_string(), Value::Number(tris.len() as f64));
                Value::Object(out)
            }),
        "molang" => json::parse(&input).and_then(|v| {
            let expr = v.get("expression").and_then(|s| s.as_str()).unwrap_or("");
            let mut env = HashMap::new();
            if let Some(obj) = v.get("env").and_then(|e| e.as_object()) {
                for (k, val) in obj {
                    if let Some(n) = val.as_f64() {
                        env.insert(k.to_lowercase(), n);
                    }
                }
            }
            let val = molang::eval(expr, &env)?;
            let mut out = BTreeMap::new();
            out.insert("ok".to_string(), Value::Bool(true));
            out.insert("value".to_string(), Value::Number(val));
            Ok(Value::Object(out))
        }),
        "render-rgba" => json::parse(&input)
            .and_then(|v| {
                let m = parse_bedrock_geo(v.get("model").unwrap_or(&v))?;
                let w = v.get("width").and_then(|x| x.as_f64()).unwrap_or(256.0) as usize;
                let h = v.get("height").and_then(|x| x.as_f64()).unwrap_or(256.0) as usize;
                let w = w.clamp(32, 2048);
                let h = h.clamp(32, 2048);
                let yaw = v.get("yaw").and_then(|x| x.as_f64()).unwrap_or(35.0);
                let pitch = v.get("pitch").and_then(|x| x.as_f64()).unwrap_or(25.0);
                let buf = render::render_rgba(&m, w, h, yaw, pitch);
                let mut out = BTreeMap::new();
                out.insert("width".to_string(), Value::Number(w as f64));
                out.insert("height".to_string(), Value::Number(h as f64));
                out.insert("bytes".to_string(), Value::Number(buf.len() as f64));
                Ok(Value::Object(out))
            }),
        _ => {
            println!("bedrock-core <visible-box|validate|pack-uv|triangulate|molang|render-rgba>");
            return;
        }
    };

    match result {
        Ok(val) => println!("{val}"),
        Err(err) => {
            eprintln!("{{\"error\":\"{}\"}}", err.replace('"', "\\\""));
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_GEO: &str = r#"{
        "format_version": "1.12.0",
        "minecraft:geometry": [{
            "description": {
                "identifier": "geometry.unit_box",
                "texture_width": 64,
                "texture_height": 64
            },
            "bones": [{
                "name": "root",
                "pivot": [0, 0, 0],
                "cubes": [
                    { "origin": [-4, 0, -4], "size": [8, 8, 8], "uv": [0, 0] },
                    { "origin": [-3, 8, -3], "size": [6, 6, 6], "uv": [0, 16] }
                ]
            }]
        }]
    }"#;

    #[test]
    fn json_and_visible_box_roundtrip() {
        let v = json::parse(SAMPLE_GEO).expect("valid json");
        let m = parse_bedrock_geo(&v).expect("valid geo");
        assert_eq!(m.identifier, "unit_box");
        let vb = calculate_visible_box(&m);
        assert!(vb[0] >= 1.0 && vb[1] >= 1.0);
    }

    #[test]
    fn triangulate_and_pack_uv() {
        let m = parse_bedrock_geo(&json::parse(SAMPLE_GEO).unwrap()).unwrap();
        assert_eq!(triangulate_model(&m).len(), 24);
        let packed = uv::pack_box_uv(&m, 0).expect("uv pack");
        let mappings = packed.get("mappings").and_then(|x| x.as_array()).unwrap();
        assert_eq!(mappings.len(), 2);
        assert!(validate_model(&m).get("valid").and_then(|x| x.as_bool()).unwrap());
    }

    #[test]
    fn molang_trig_and_render_rgba() {
        let mut env = HashMap::new();
        env.insert("query.anim_time".to_string(), 0.25);
        let v = molang::eval("math.sin(q.anim_time * 360) * 30", &env).expect("molang");
        assert!((v - 30.0).abs() < 1e-6);

        let m = parse_bedrock_geo(&json::parse(SAMPLE_GEO).unwrap()).unwrap();
        let buf = render::render_rgba(&m, 64, 64, 35.0, 25.0);
        assert_eq!(buf.len(), 64 * 64 * 4);
    }
}
