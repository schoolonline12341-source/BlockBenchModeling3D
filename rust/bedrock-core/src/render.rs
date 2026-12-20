//! Zero-dependency Z-buffered software rasterizer outputting raw RGBA frames.

use crate::bedrock::{triangulate_model, GeoModel};
use crate::math::{v3_cross, v3_dot, v3_len, v3_norm, v3_sub};

fn face_color(face: &str) -> [u8; 3] {
    match face {
        "north" => [70, 145, 255],
        "east" => [255, 95, 95],
        "south" => [90, 210, 130],
        "west" => [255, 195, 70],
        "up" => [175, 115, 255],
        "down" => [110, 215, 230],
        _ => [190, 200, 215],
    }
}

pub fn render_rgba(model: &GeoModel, width: usize, height: usize, yaw_deg: f64, pitch_deg: f64) -> Vec<u8> {
    let tris = triangulate_model(model);
    let (mut min_x, mut min_y, mut min_z) = (f64::INFINITY, f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y, mut max_z) = (f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for t in &tris {
        for p in t.positions {
            min_x = min_x.min(p[0]);
            min_y = min_y.min(p[1]);
            min_z = min_z.min(p[2]);
            max_x = max_x.max(p[0]);
            max_y = max_y.max(p[1]);
            max_z = max_z.max(p[2]);
        }
    }
    if !min_x.is_finite() {
        min_x = -8.0; min_y = 0.0; min_z = -8.0; max_x = 8.0; max_y = 16.0; max_z = 8.0;
    }
    let target = [(min_x + max_x) * 0.5, (min_y + max_y) * 0.5, (min_z + max_z) * 0.5];
    let radius = (v3_len([max_x - min_x, max_y - min_y, max_z - min_z]) * 0.55).max(8.0);
    let dist = radius * 2.4;
    let yaw = yaw_deg.to_radians();
    let pitch = pitch_deg.clamp(-89.5, 89.5).to_radians();
    let eye = [
        target[0] + yaw.sin() * pitch.cos() * dist,
        target[1] + pitch.sin() * dist,
        target[2] + yaw.cos() * pitch.cos() * dist,
    ];
    let fwd = v3_norm(v3_sub(target, eye));
    let world_up = if fwd[1].abs() > 0.98 { [0.0, 0.0, -1.0] } else { [0.0, 1.0, 0.0] };
    let right = v3_norm(v3_cross(fwd, world_up));
    let up = v3_cross(right, fwd);
    let focal = (height as f64 * 0.5) / (20.0_f64.to_radians()).tan();
    let light = v3_norm([0.45, 0.85, 0.6]);

    let mut rgba = vec![0u8; width * height * 4];
    let mut depth = vec![f64::INFINITY; width * height];

    for y in 0..height {
        let t = y as f64 / (height.max(2) - 1) as f64;
        let r = (28.0 + t * 14.0) as u8;
        let g = (33.0 + t * 16.0) as u8;
        let b = (42.0 + t * 20.0) as u8;
        for x in 0..width {
            let o = (y * width + x) * 4;
            rgba[o] = r;
            rgba[o + 1] = g;
            rgba[o + 2] = b;
            rgba[o + 3] = 255;
        }
    }

    let project = |p: [f64; 3]| -> Option<[f64; 3]> {
        let rel = v3_sub(p, eye);
        let cz = v3_dot(rel, fwd);
        if cz <= 0.1 {
            return None;
        }
        let cx = v3_dot(rel, right);
        let cy = v3_dot(rel, up);
        Some([
            width as f64 * 0.5 + (cx * focal) / cz,
            height as f64 * 0.5 - (cy * focal) / cz,
            cz,
        ])
    };

    for tri in &tris {
        let (Some(p0), Some(p1), Some(p2)) = (project(tri.positions[0]), project(tri.positions[1]), project(tri.positions[2])) else {
            continue;
        };
        let area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
        if area.abs() < 1e-4 {
            continue;
        }
        let min_px = p0[0].min(p1[0]).min(p2[0]).floor().max(0.0) as usize;
        let max_px = p0[0].max(p1[0]).max(p2[0]).ceil().min((width - 1) as f64) as usize;
        let min_py = p0[1].min(p1[1]).min(p2[1]).floor().max(0.0) as usize;
        let max_py = p0[1].max(p1[1]).max(p2[1]).ceil().min((height - 1) as f64) as usize;
        let shade = 0.42 + 0.58 * v3_dot(tri.normal, light).abs();
        let base = face_color(tri.face);
        let (iz0, iz1, iz2) = (1.0 / p0[2], 1.0 / p1[2], 1.0 / p2[2]);

        for y in min_py..=max_py {
            for x in min_px..=max_px {
                let px = x as f64 + 0.5;
                let py = y as f64 + 0.5;
                let w0 = ((p1[0] - px) * (p2[1] - py) - (p2[0] - px) * (p1[1] - py)) / area;
                let w1 = ((p2[0] - px) * (p0[1] - py) - (p0[0] - px) * (p2[1] - py)) / area;
                let w2 = 1.0 - w0 - w1;
                if w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4 {
                    continue;
                }
                let z = 1.0 / (w0 * iz0 + w1 * iz1 + w2 * iz2);
                let idx = y * width + x;
                if z < depth[idx] {
                    depth[idx] = z;
                    let o = idx * 4;
                    rgba[o] = ((base[0] as f64) * shade).clamp(0.0, 255.0) as u8;
                    rgba[o + 1] = ((base[1] as f64) * shade).clamp(0.0, 255.0) as u8;
                    rgba[o + 2] = ((base[2] as f64) * shade).clamp(0.0, 255.0) as u8;
                    rgba[o + 3] = 255;
                }
            }
        }
    }

    rgba
}
