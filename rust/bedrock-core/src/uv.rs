//! Deterministic Box UV shelf packer matching bedrock-bb's Node.js engine.

use std::collections::BTreeMap;

use crate::bedrock::GeoModel;
use crate::json::Value;

fn next_pow2(n: usize) -> usize {
    let mut p = 16usize;
    while p < n {
        p *= 2;
    }
    p
}

pub fn pack_box_uv(model: &GeoModel, padding: usize) -> Result<Value, String> {
    struct Item {
        name: String,
        w: usize,
        h: usize,
    }
    let mut items = Vec::new();
    let mut total_area = 0usize;
    let mut widest = 16usize;
    for bone in &model.bones {
        for c in &bone.cubes {
            let sx = (c.to[0] - c.from[0]).abs().ceil() as usize;
            let sy = (c.to[1] - c.from[1]).abs().ceil() as usize;
            let sz = (c.to[2] - c.from[2]).abs().ceil() as usize;
            let iw = 2 * (sz + sx);
            let ih = sz + sy;
            if iw == 0 && ih == 0 {
                continue;
            }
            let w = iw + padding;
            let h = ih + padding;
            total_area += w * h;
            if w > widest {
                widest = w;
            }
            items.push(Item { name: c.name.clone(), w, h });
        }
    }
    items.sort_by(|a, b| b.h.cmp(&a.h).then(b.w.cmp(&a.w)).then(a.name.cmp(&b.name)));

    let est = ((total_area as f64) * 1.25).sqrt().ceil() as usize;
    let mut atlas_w = next_pow2(widest.max(est));
    let mut placements = Vec::new();
    let mut used_h;

    loop {
        placements.clear();
        let (mut x, mut y, mut shelf_h) = (0usize, 0usize, 0usize);
        let mut ok = true;
        for it in &items {
            if it.w > atlas_w {
                ok = false;
                break;
            }
            if x + it.w > atlas_w {
                x = 0;
                y += shelf_h;
                shelf_h = 0;
            }
            placements.push((it.name.clone(), x, y));
            x += it.w;
            if it.h > shelf_h {
                shelf_h = it.h;
            }
        }
        used_h = y + shelf_h;
        if ok || atlas_w >= 4096 {
            break;
        }
        atlas_w *= 2;
    }

    let final_h = next_pow2(used_h.max(16));
    let mut list = Vec::new();
    for (name, x, y) in placements {
        let mut m = BTreeMap::new();
        m.insert("cube".to_string(), Value::Str(name));
        m.insert("uv_offset".to_string(), Value::Array(vec![Value::Number(x as f64), Value::Number(y as f64)]));
        list.push(Value::Object(m));
    }

    let mut out = BTreeMap::new();
    out.insert("texture_width".to_string(), Value::Number(atlas_w as f64));
    out.insert("texture_height".to_string(), Value::Number(final_h as f64));
    out.insert("mappings".to_string(), Value::Array(list));
    Ok(Value::Object(out))
}
