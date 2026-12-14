//! Lenient field readers for decoded KV3 data.

use crate::deadlock::kv3::{Kv3Node, Kv3Value};

pub fn arr(node: &Kv3Node) -> &[Kv3Node] {
    match &node.value {
        Kv3Value::Array(items) => items,
        _ => &[],
    }
}

pub fn num(node: &Kv3Node, key: &str) -> f64 {
    node.get(key).and_then(Kv3Node::as_f64).unwrap_or(0.0)
}

pub fn text<'a>(node: &'a Kv3Node, key: &str) -> &'a str {
    node.get(key).and_then(Kv3Node::as_str).unwrap_or("")
}

pub fn boolean(node: &Kv3Node, key: &str) -> bool {
    match node.get(key).map(|n| &n.value) {
        Some(Kv3Value::Bool(b)) => *b,
        Some(_) => num(node, key) != 0.0,
        None => false,
    }
}

pub fn floats(node: &Kv3Node, key: &str) -> Vec<f32> {
    node.get(key)
        .map(arr)
        .unwrap_or_default()
        .iter()
        .filter_map(Kv3Node::as_f64)
        .map(|v| v as f32)
        .collect()
}
