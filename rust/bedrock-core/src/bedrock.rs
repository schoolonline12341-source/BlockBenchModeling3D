//! Bedrock 1.12.0+ geometry loader, bone hierarchy transforms, visible_bounds, and validation.

use std::collections::{BTreeMap, HashMap, HashSet};

use crate::json::Value;
use crate::math::{
    cube_corners, m4_identity, m4_mul, m4_pivot_rot, m4_transform_dir, m4_transform_point,
    v3_norm, Mat4, Vec3,
};

#[derive(Debug, Clone)]
pub struct Cube {
    pub name: String,
    pub bone: String,
    pub from: Vec3,
    pub to: Vec3,
    pub pivot: Vec3,
    pub rotation: Vec3,
    pub inflate: f64,
    pub box_uv: bool,
    pub uv_offset: [f64; 2],
    pub mirror: bool,
}

#[derive(Debug, Clone)]
pub struct Bone {
    pub name: String,
    pub parent: Option<String>,
    pub pivot: Vec3,
    pub rotation: Vec3,
    pub binding: Option<String>,
    pub mirror: bool,
    pub cubes: Vec<Cube>,
}

#[derive(Debug, Clone)]
pub struct GeoModel {
    pub identifier: String,
    pub texture_width: f64,
    pub texture_height: f64,
    pub bones: Vec<Bone>,
}

#[derive(Debug, Clone)]
pub struct Triangle {
    pub face: &'static str,
    pub positions: [Vec3; 3],
    pub normal: Vec3,
}

fn read_vec3(v: Option<&Value>, default: Vec3) -> Vec3 {
    if let Some(arr) = v.and_then(|x| x.as_array()) {
        if arr.len() >= 3 {
            return [
                arr[0].as_f64().unwrap_or(default[0]),
                arr[1].as_f64().unwrap_or(default[1]),
                arr[2].as_f64().unwrap_or(default[2]),
            ];
        }
    }
    default
}

pub fn parse_bedrock_geo(root: &Value) -> Result<GeoModel, String> {
    let geo = root
        .get("minecraft:geometry")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .ok_or("Missing minecraft:geometry[0]")?;
    let desc = geo.get("description").ok_or("Missing description")?;
    let identifier = desc
        .get("identifier")
        .and_then(|v| v.as_str())
        .unwrap_or("geometry.unknown");
    let identifier = identifier
        .strip_prefix("geometry.")
        .unwrap_or(identifier)
        .to_string();
    let texture_width = desc.get("texture_width").and_then(|v| v.as_f64()).unwrap_or(16.0);
    let texture_height = desc.get("texture_height").and_then(|v| v.as_f64()).unwrap_or(16.0);

    let mut bones = Vec::new();
    if let Some(raw_bones) = geo.get("bones").and_then(|v| v.as_array()) {
        for b in raw_bones {
            let name = b
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("bone")
                .to_string();
            let parent = b.get("parent").and_then(|v| v.as_str()).map(|s| s.to_string());
            let raw_pivot = read_vec3(b.get("pivot"), [0.0, 0.0, 0.0]);
            let pivot = [-raw_pivot[0], raw_pivot[1], raw_pivot[2]];
            let raw_rot = read_vec3(b.get("rotation"), [0.0, 0.0, 0.0]);
            let rotation = [-raw_rot[0], -raw_rot[1], raw_rot[2]];
            let binding = b.get("binding").and_then(|v| v.as_str()).map(|s| s.to_string());
            let mirror = b.get("mirror").and_then(|v| v.as_bool()).unwrap_or(false);
            let bone_inflate = b.get("inflate").and_then(|v| v.as_f64()).unwrap_or(0.0);

            let mut cubes = Vec::new();
            if let Some(raw_cubes) = b.get("cubes").and_then(|v| v.as_array()) {
                for (ci, c) in raw_cubes.iter().enumerate() {
                    let size = read_vec3(c.get("size"), [0.0, 0.0, 0.0]);
                    let raw_org = read_vec3(c.get("origin"), [0.0, 0.0, 0.0]);
                    let from = [-(raw_org[0] + size[0]), raw_org[1], raw_org[2]];
                    let to = [from[0] + size[0], from[1] + size[1], from[2] + size[2]];
                    let cpivot = if c.get("pivot").is_some() {
                        let p = read_vec3(c.get("pivot"), [0.0, 0.0, 0.0]);
                        [-p[0], p[1], p[2]]
                    } else {
                        pivot
                    };
                    let crot = if c.get("rotation").is_some() {
                        let r = read_vec3(c.get("rotation"), [0.0, 0.0, 0.0]);
                        [-r[0], -r[1], r[2]]
                    } else {
                        [0.0, 0.0, 0.0]
                    };
                    let inflate = c.get("inflate").and_then(|v| v.as_f64()).unwrap_or(bone_inflate);
                    let (box_uv, uv_offset) = match c.get("uv") {
                        Some(Value::Array(arr)) if arr.len() >= 2 => (
                            true,
                            [
                                arr[0].as_f64().unwrap_or(0.0),
                                arr[1].as_f64().unwrap_or(0.0),
                            ],
                        ),
                        _ => (false, [0.0, 0.0]),
                    };
                    let cmirror = c.get("mirror").and_then(|v| v.as_bool()).unwrap_or(mirror);
                    cubes.push(Cube {
                        name: c
                            .get("name")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| format!("{name}_{ci}")),
                        bone: name.clone(),
                        from,
                        to,
                        pivot: cpivot,
                        rotation: crot,
                        inflate,
                        box_uv,
                        uv_offset,
                        mirror: cmirror,
                    });
                }
            }

            bones.push(Bone {
                name,
                parent,
                pivot,
                rotation,
                binding,
                mirror,
                cubes,
            });
        }
    }

    Ok(GeoModel {
        identifier,
        texture_width,
        texture_height,
        bones,
    })
}

pub fn compute_bone_worlds(model: &GeoModel) -> HashMap<String, Mat4> {
    let by_name: HashMap<String, &Bone> = model
        .bones
        .iter()
        .map(|b| (b.name.to_lowercase(), b))
        .collect();
    let mut cache: HashMap<String, Mat4> = HashMap::new();
    let mut visiting: HashSet<String> = HashSet::new();

    fn solve(
        bone: &Bone,
        by_name: &HashMap<String, &Bone>,
        cache: &mut HashMap<String, Mat4>,
        visiting: &mut HashSet<String>,
    ) -> Mat4 {
        let key = bone.name.to_lowercase();
        if let Some(m) = cache.get(&key) {
            return *m;
        }
        if !visiting.insert(key.clone()) {
            return m4_identity();
        }
        let local = m4_pivot_rot(bone.pivot, bone.rotation);
        let world = if let Some(parent_name) = &bone.parent {
            if let Some(parent) = by_name.get(&parent_name.to_lowercase()) {
                m4_mul(solve(parent, by_name, cache, visiting), local)
            } else {
                local
            }
        } else {
            local
        };
        visiting.remove(&key);
        cache.insert(key, world);
        world
    }

    for bone in &model.bones {
        solve(bone, &by_name, &mut cache, &mut visiting);
    }
    cache
}

pub fn calculate_visible_box(model: &GeoModel) -> [f64; 3] {
    let worlds = compute_bone_worlds(model);
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut has_any = false;

    for bone in &model.bones {
        let bm = *worlds.get(&bone.name.to_lowercase()).unwrap_or(&m4_identity());
        for cube in &bone.cubes {
            has_any = true;
            let cm = m4_mul(bm, m4_pivot_rot(cube.pivot, cube.rotation));
            for c in cube_corners(cube.from, cube.to, cube.inflate) {
                let w = m4_transform_point(cm, c);
                for i in 0..3 {
                    if w[i] < min[i] {
                        min[i] = w[i];
                    }
                    if w[i] > max[i] {
                        max[i] = w[i];
                    }
                }
            }
        }
    }
    if !has_any {
        return [0.0, 0.0, 0.0];
    }
    let smin = [min[0] + 8.0, min[1] + 8.0, min[2] + 8.0];
    let smax = [max[0] + 8.0, max[1] + 8.0, max[2] + 8.0];
    let radius = smax[0].max(smax[2]).max(-smin[0]).max(-smin[2]);
    let width = ((radius * 2.0) / 16.0).ceil();
    let y_min = (smin[1] / 16.0).floor();
    let y_max = (smax[1] / 16.0).ceil();
    [width, y_max - y_min, (y_max + y_min) * 0.5]
}

pub fn triangulate_model(model: &GeoModel) -> Vec<Triangle> {
    let worlds = compute_bone_worlds(model);
    let mut tris = Vec::new();
    for bone in &model.bones {
        let bm = *worlds.get(&bone.name.to_lowercase()).unwrap_or(&m4_identity());
        for cube in &bone.cubes {
            let cm = m4_mul(bm, m4_pivot_rot(cube.pivot, cube.rotation));
            let inf = cube.inflate;
            let (x0, y0, z0) = (cube.from[0] - inf, cube.from[1] - inf, cube.from[2] - inf);
            let (x1, y1, z1) = (cube.to[0] + inf, cube.to[1] + inf, cube.to[2] + inf);
            let faces: [(&'static str, [Vec3; 4], Vec3); 6] = [
                ("north", [[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]], [0.0, 0.0, -1.0]),
                ("south", [[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]], [0.0, 0.0, 1.0]),
                ("east", [[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]], [1.0, 0.0, 0.0]),
                ("west", [[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]], [-1.0, 0.0, 0.0]),
                ("up", [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], [0.0, 1.0, 0.0]),
                ("down", [[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]], [0.0, -1.0, 0.0]),
            ];
            for (name, verts, norm) in faces {
                let wv = [
                    m4_transform_point(cm, verts[0]),
                    m4_transform_point(cm, verts[1]),
                    m4_transform_point(cm, verts[2]),
                    m4_transform_point(cm, verts[3]),
                ];
                let wn = v3_norm(m4_transform_dir(cm, norm));
                tris.push(Triangle { face: name, positions: [wv[0], wv[1], wv[2]], normal: wn });
                tris.push(Triangle { face: name, positions: [wv[0], wv[2], wv[3]], normal: wn });
            }
        }
    }
    tris
}

pub fn validate_model(model: &GeoModel) -> Value {
    let mut issues = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut by_name: HashMap<String, Option<&str>> = HashMap::new();
    for bone in &model.bones {
        let key = bone.name.to_lowercase();
        if !seen.insert(key.clone()) {
            let mut m = BTreeMap::new();
            m.insert("check".to_string(), Value::Str("duplicate_bone".to_string()));
            m.insert("severity".to_string(), Value::Str("error".to_string()));
            m.insert("target".to_string(), Value::Str(bone.name.clone()));
            issues.push(Value::Object(m));
        }
        by_name.insert(key, bone.parent.as_deref());
    }
    for bone in &model.bones {
        if let Some(p) = &bone.parent {
            if !by_name.contains_key(&p.to_lowercase()) {
                let mut m = BTreeMap::new();
                m.insert("check".to_string(), Value::Str("missing_parent".to_string()));
                m.insert("severity".to_string(), Value::Str("error".to_string()));
                m.insert("target".to_string(), Value::Str(bone.name.clone()));
                issues.push(Value::Object(m));
            }
        }
        for c in &bone.cubes {
            if c.to[0] < c.from[0] || c.to[1] < c.from[1] || c.to[2] < c.from[2] {
                let mut m = BTreeMap::new();
                m.insert("check".to_string(), Value::Str("negative_cube_size".to_string()));
                m.insert("severity".to_string(), Value::Str("error".to_string()));
                m.insert("target".to_string(), Value::Str(c.name.clone()));
                issues.push(Value::Object(m));
            }
        }
    }
    let valid = issues.is_empty();
    let mut out = BTreeMap::new();
    out.insert("valid".to_string(), Value::Bool(valid));
    out.insert("issues".to_string(), Value::Array(issues));
    Value::Object(out)
}
