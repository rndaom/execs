//! Dev tool: writes character, hands and building packs from a TF2 install to a
//! folder. `scene_cast_export <tf2 folder> <output folder> <jobs.json>`; each
//! job is `{ out, kind, class?, weapon?, body?, model?, skin?, sequence?, mods? }`,
//! where `mods` are packs mounted over the game, the last one on top.

use std::path::Path;
use std::time::Instant;

use execs_core::scene::{cast, files::GameFiles, weapon::Weapon};
use serde::Deserialize;

#[derive(Deserialize)]
struct Job {
    out: String,
    kind: String,
    #[serde(default)]
    class: String,
    weapon: Option<Weapon>,
    body: Option<String>,
    #[serde(default)]
    model: String,
    #[serde(default)]
    skin: u32,
    sequence: Option<String>,
    #[serde(default)]
    mods: Vec<String>,
}

fn run(root: &Path, job: &Job) -> Result<(Vec<u8>, u128), String> {
    let mut files = GameFiles::stock(root);
    for pack in &job.mods {
        if !files.put_first(Path::new(pack)) {
            return Err(format!("{pack} could not be opened."));
        }
    }
    let start = Instant::now();
    let bytes = match (job.kind.as_str(), &job.weapon) {
        ("character", weapon) => {
            cast::character(&files, &job.class, weapon.as_ref(), job.body.as_deref())
        }
        ("hands", Some(weapon)) => cast::hands(&files, &job.class, weapon),
        ("prop", _) => cast::prop(&files, &job.model, job.skin, job.sequence.as_deref()),
        _ => Err("Unknown kind of job.".into()),
    }?;
    Ok((bytes, start.elapsed().as_millis()))
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [root, out, jobs] = &args[..] else {
        eprintln!("usage: scene_cast_export <tf2 folder> <output folder> <jobs.json>");
        std::process::exit(2);
    };
    let text = std::fs::read_to_string(jobs).expect("jobs file");
    let jobs: Vec<Job> = serde_json::from_str(&text).expect("jobs");
    for job in &jobs {
        match run(Path::new(root), job) {
            Ok((bytes, time)) => {
                let path = Path::new(out).join(&job.out);
                let part = path.with_extension("part");
                if let Some(dir) = path.parent() {
                    std::fs::create_dir_all(dir).expect("output folder");
                }
                std::fs::write(&part, &bytes).expect("write");
                std::fs::rename(&part, &path).expect("rename");
                println!("{}\t{time} ms\t{} KB", job.out, bytes.len() / 1024);
            }
            Err(error) => println!("{}\tFAILED\t{error}", job.out),
        }
    }
}
