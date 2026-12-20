//! 3D math primitives matching Blockbench's Bedrock coordinate conventions (ZYX Euler order).

pub type Vec3 = [f64; 3];
pub type Mat4 = [f64; 16];

const DEG2RAD: f64 = std::f64::consts::PI / 180.0;

pub fn v3_sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn v3_dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn v3_cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

pub fn v3_len(a: Vec3) -> f64 {
    v3_dot(a, a).sqrt()
}

pub fn v3_norm(a: Vec3) -> Vec3 {
    let l = v3_len(a);
    if l < 1e-12 {
        [0.0, 0.0, 0.0]
    } else {
        [a[0] / l, a[1] / l, a[2] / l]
    }
}

pub fn m4_identity() -> Mat4 {
    [
        1.0, 0.0, 0.0, 0.0,
        0.0, 1.0, 0.0, 0.0,
        0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
    ]
}

pub fn m4_mul(a: Mat4, b: Mat4) -> Mat4 {
    let mut out = [0.0; 16];
    for col in 0..4 {
        let b0 = b[col * 4];
        let b1 = b[col * 4 + 1];
        let b2 = b[col * 4 + 2];
        let b3 = b[col * 4 + 3];
        out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
        out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
        out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
        out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    out
}

pub fn m4_translate(x: f64, y: f64, z: f64) -> Mat4 {
    [
        1.0, 0.0, 0.0, 0.0,
        0.0, 1.0, 0.0, 0.0,
        0.0, 0.0, 1.0, 0.0,
        x, y, z, 1.0,
    ]
}

pub fn m4_rot_x(deg: f64) -> Mat4 {
    let (s, c) = (deg * DEG2RAD).sin_cos();
    [
        1.0, 0.0, 0.0, 0.0,
        0.0, c, s, 0.0,
        0.0, -s, c, 0.0,
        0.0, 0.0, 0.0, 1.0,
    ]
}

pub fn m4_rot_y(deg: f64) -> Mat4 {
    let (s, c) = (deg * DEG2RAD).sin_cos();
    [
        c, 0.0, -s, 0.0,
        0.0, 1.0, 0.0, 0.0,
        s, 0.0, c, 0.0,
        0.0, 0.0, 0.0, 1.0,
    ]
}

pub fn m4_rot_z(deg: f64) -> Mat4 {
    let (s, c) = (deg * DEG2RAD).sin_cos();
    [
        c, s, 0.0, 0.0,
        -s, c, 0.0, 0.0,
        0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
    ]
}

pub fn m4_pivot_rot(pivot: Vec3, rot_deg: Vec3) -> Mat4 {
    let r = m4_mul(m4_mul(m4_rot_z(rot_deg[2]), m4_rot_y(rot_deg[1])), m4_rot_x(rot_deg[0]));
    let t1 = m4_translate(pivot[0], pivot[1], pivot[2]);
    let t0 = m4_translate(-pivot[0], -pivot[1], -pivot[2]);
    m4_mul(m4_mul(t1, r), t0)
}

pub fn m4_transform_point(m: Mat4, p: Vec3) -> Vec3 {
    [
        m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
        m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
        m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    ]
}

pub fn m4_transform_dir(m: Mat4, d: Vec3) -> Vec3 {
    [
        m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
        m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
        m[2] * d[0] + m[6] * d[1] + m[10] * d[2],
    ]
}

pub fn cube_corners(from: Vec3, to: Vec3, inflate: f64) -> [Vec3; 8] {
    let (x0, y0, z0) = (from[0] - inflate, from[1] - inflate, from[2] - inflate);
    let (x1, y1, z1) = (to[0] + inflate, to[1] + inflate, to[2] + inflate);
    [
        [x0, y0, z0],
        [x0, y0, z1],
        [x0, y1, z0],
        [x0, y1, z1],
        [x1, y0, z0],
        [x1, y0, z1],
        [x1, y1, z0],
        [x1, y1, z1],
    ]
}
