//! Builds the five parts of a HUD the preview shows, from the same files the
//! game lays them out from.

use std::cell::OnceCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::rc::Rc;

use super::animations::{Animations, Looks};
use super::layout::{position, size, OUT_OF_SIGHT, TALL, WIDE};
use super::panel::{Border, Camera, Health, Kind, Look, Panel, Points, Row, Slices, Team, When};
use super::scheme::{Color, Scheme, WHITE};
use super::tree::{apply_conditions, number, Block, Node, Reader, MAX_WORD_BYTES};
use crate::scene::files::GameFiles;

/// The timer reads as it does in a match.
const MATCH: [&str; 1] = ["if_match"];

const LABELS: [&str; 4] = ["cexlabel", "label", "ctflabel", "cexrichtext"];
const BUTTONS: [&str; 6] = [
    "cexbutton",
    "ceximagebutton",
    "button",
    "ctfbutton",
    "cteambutton",
    "cmainmenubutton",
];
const MODELS: [&str; 4] = [
    "ctfplayermodelpanel",
    "cmodelpanel",
    "cbasemodelpanel",
    "cclassloadoutpanel",
];
const PIN_NAMES: [&str; 8] = [
    "pin_topleft",
    "pin_topright",
    "pin_bottomleft",
    "pin_bottomright",
    "pin_center_top",
    "pin_center_right",
    "pin_center_bottom",
    "pin_center_left",
];
/// Blocks that hold settings, not controls.
const SETTINGS: [&str; 8] = [
    "model",
    "customclassdata",
    "playerpanels_kv",
    "subimage",
    "particleeffects",
    "roundindicatorpanel_kv",
    "roundwinpanelred_kv",
    "roundwinpanelblue_kv",
];
/// What the match timer's file holds besides the timer.
const OTHER_MATCH_PARTS: [&str; 10] = [
    "countdownlabel",
    "countdownlabelshadow",
    "roundsignmodel",
    "matchdoors",
    "frontparticlepanel",
    "rankuplabel",
    "rankupshadowlabel",
    "blueteampanel",
    "redteampanel",
    "roundcounter",
];
const PORTRAITS: [&str; 10] = [
    "scout",
    "soldier",
    "pyro",
    "demoman",
    "heavy",
    "engineer",
    "medic",
    "sniper",
    "spy",
    "silhouette",
];

pub struct Builder<'a> {
    reader: Reader<'a>,
    pub scheme: Scheme,
    animations: Animations,
    layout: Block,
    icons: OnceCell<Block>,
}

fn flag(block: &Block, key: &str) -> bool {
    block.flag(key)
}

fn slices(block: &Block) -> Slices {
    [
        "src_corner_width",
        "src_corner_height",
        "draw_corner_width",
        "draw_corner_height",
    ]
    .map(|k| block.number(k, 0.0))
}

fn material(image: Option<&str>) -> Option<String> {
    let image = image?.trim();
    (!image.is_empty()).then(|| format!("vgui/{image}"))
}

/// An element's own file with what the file around it says about the same controls,
/// which the game applies last.
fn answered(mut file: Block, outer: Option<&Block>) -> Block {
    // Of several blocks with one name, the last is the strongest.
    let mut said: HashMap<Rc<str>, Block> = HashMap::new();
    let entries = outer.map_or(&[][..], Block::entries);
    for (name, node) in entries.iter().rev() {
        if let Node::Block(block) = node {
            said.entry(name.clone()).or_default().merge(block.clone());
        }
    }
    for (name, _) in entries {
        if let Some(block) = said.remove(name) {
            file.put_over(name.clone(), block);
        }
    }
    file
}

/// Finds all of them in one go, since a language file is several megabytes.
fn words(file: &str, names: &BTreeSet<String>) -> BTreeMap<String, String> {
    let mut wanted: HashMap<String, Vec<&String>> = HashMap::new();
    for name in names {
        let key = name.strip_prefix('#').unwrap_or(name).to_ascii_lowercase();
        wanted.entry(key).or_default().push(name);
    }
    let longest = wanted.keys().map(String::len).max().unwrap_or(0);
    let mut out = BTreeMap::new();
    let mut from = None;
    for (at, _) in file.match_indices('"') {
        let Some(from) = from.replace(at + 1) else {
            continue;
        };
        if at - from > longest {
            continue;
        }
        let Some(names) = wanted.remove(&file[from..at].to_ascii_lowercase()) else {
            continue;
        };
        let value = file[at + 1..].trim_start().strip_prefix('"');
        let value = value.and_then(|v| v.split('"').next());
        if let Some(value) = value.filter(|v| v.len() <= MAX_WORD_BYTES) {
            out.extend(names.into_iter().map(|n| (n.clone(), value.to_string())));
        }
    }
    out
}

impl<'a> Builder<'a> {
    pub fn new(files: &'a GameFiles) -> Self {
        let reader = Reader::new(files);
        Self {
            scheme: Scheme::read(&reader),
            animations: Animations::read(&reader),
            layout: reader.load("scripts/hudlayout.res").unwrap_or_default(),
            reader,
            icons: OnceCell::new(),
        }
    }

    /// Materials of the pictures laid over the whole screen, which is how a HUD
    /// makes the held weapon see-through.
    pub fn covers(&self) -> impl Iterator<Item = String> + '_ {
        let covers = |panel: &Block, at: &str, length: &str, whole: f64, other: f64| {
            let length = size(panel.get(length), whole, other);
            let from = position(panel.get(at), length, whole);
            from < 1.0 && from + length > whole - 1.0
        };
        let panels = self.layout.blocks().filter(move |(_, panel)| {
            let kind = panel.get("controlname").unwrap_or_default();
            kind.eq_ignore_ascii_case("imagepanel")
                && panel.number("visible", 1.0) != 0.0
                && panel.number("enabled", 1.0) != 0.0
                && covers(panel, "xpos", "wide", WIDE, TALL)
                && covers(panel, "ypos", "tall", TALL, WIDE)
        });
        panels.filter_map(|(_, panel)| material(panel.get("image")))
    }

    fn color(&self, name: Option<&str>) -> Option<Color> {
        self.scheme.color(name)
    }

    fn resource(&self, name: &str, conditions: &[&str]) -> Block {
        let mut block = self
            .reader
            .load(&format!("resource/ui/{name}"))
            .unwrap_or_default();
        apply_conditions(&mut block, conditions);
        block
    }

    fn place(&self, d: &Block, out: &mut Panel) {
        let word = |key: &str| d.get(key).map(|t| t.trim().to_lowercase());
        let place = Look {
            x: word("xpos"),
            y: word("ypos"),
            w: word("wide"),
            h: word("tall"),
            visible: d.get("visible").map(|v| number(Some(v), 0.0) != 0.0),
            alpha: d
                .get("alpha")
                .map(|_| d.whole("alpha", 0).clamp(0, 255) as u8),
            ..Look::default()
        };
        out.look.put(&place);
        if d.get("zpos").is_some() {
            out.z = Some(d.whole("zpos", 0));
        }
        out.in_parent |= d.number("proportionaltoparent", 0.0) == 1.0;
        if let Some(sibling) = word("pin_to_sibling").filter(|s| !s.is_empty()) {
            let corner = |key: &str| {
                let name = word(key).unwrap_or_default();
                let named = PIN_NAMES.iter().position(|p| *p == name);
                named.unwrap_or_else(|| (d.whole(key, 0).max(0) as usize).min(PIN_NAMES.len() - 1))
            };
            out.pin = Some((
                sibling,
                corner("pin_corner_to_sibling"),
                corner("pin_to_sibling_corner"),
            ));
        }
    }

    fn paint(&self, d: &Block, out: &mut Panel, back: Option<Color>) {
        let own = d.get("bgcolor_override").filter(|t| !t.is_empty());
        let back = if own.is_some() { self.color(own) } else { back };
        let kind = d.whole("paintbackgroundtype", 0);
        if kind == 2 {
            out.round = Some(d.whole("roundedcorners", 15) as u8 & 15);
        }
        if back.is_some_and(|c| c[3] > 0) && d.number("paintbackground", 1.0) != 0.0 {
            out.look.back = back;
        }
        let border = d.get("border").or(d.get("border_default"));
        if let (Some(name), true) = (border, d.number("paintborder", 1.0) != 0.0) {
            out.border = self.scheme.border(name).map(|b| self.border(b));
        }
    }

    fn border(&self, b: &Block) -> Border {
        let kind = b.get("bordertype").unwrap_or_default().to_lowercase();
        if kind == "image" || kind == "scalable_image" {
            return Border {
                picture: material(b.get("image")),
                color: Some(self.color(b.get("color")).unwrap_or(WHITE)),
                slices: Some(slices(b)),
                ..Border::default()
            };
        }
        let lines = ["left", "right", "top", "bottom"].map(|side| {
            let side = b.block(side).into_iter().flat_map(Block::blocks);
            side.take(16)
                .map(|(_, line)| self.color(line.get("color")).unwrap_or_default())
                .collect()
        });
        Border {
            lines: Some(lines),
            ..Border::default()
        }
    }

    fn icon(&self, name: &str) -> Option<(String, [i32; 4])> {
        let icons = self.icons.get_or_init(|| {
            let mut all = Block::default();
            for file in ["scripts/mod_textures.txt", "scripts/hud_textures.txt"] {
                let root = self.reader.load(file).unwrap_or_default();
                if let Some(list) = root.block("texturedata") {
                    for (name, node) in list.entries() {
                        all.push(name.clone(), node.clone());
                    }
                }
            }
            all
        });
        let icon = icons.block(&name.trim().to_lowercase())?;
        let file = icon.get("file")?.to_string();
        Some((
            file,
            ["x", "y", "width", "height"].map(|k| icon.whole(k, 0)),
        ))
    }

    /// What the game's own language file says for names such as `#TF_Something`.
    pub fn words(&self, names: &BTreeSet<String>) -> BTreeMap<String, String> {
        if names.is_empty() {
            return BTreeMap::new();
        }
        let bytes = self.reader.files.read("resource/tf_english.txt");
        words(&super::tree::decode(&bytes.unwrap_or_default()), names)
    }

    fn label(&self, d: &Block, out: &mut Panel) {
        out.kind = Kind::Label;
        out.text = d.get("labeltext").map(String::from);
        let align = d
            .get("textalignment")
            .unwrap_or("west")
            .trim()
            .to_lowercase();
        out.align = Some(match align.as_str() {
            "north-west" => 0,
            "north" => 1,
            "north-east" => 2,
            "center" => 4,
            "east" | "right" => 5,
            "south-west" => 6,
            "south" => 7,
            "south-east" => 8,
            _ => 3,
        });
        out.look.font = self.scheme.font(&self.reader, d.get("font"));
        let (color, back) = if BUTTONS.contains(&out.class.as_str()) {
            let color = self.color(d.get("defaultfgcolor_override"));
            let back = self.color(d.get("defaultbgcolor_override"));
            (
                color.or_else(|| self.color(Some("button.textcolor"))),
                back.or_else(|| self.color(Some("button.bgcolor"))),
            )
        } else {
            let own = d
                .get("fgcolor")
                .filter(|t| !t.is_empty() && out.class != "label");
            let color = self.color(d.get("fgcolor_override")).or_else(|| match own {
                Some(name) => self.color(Some(name)),
                None => self.color(Some("label.textcolor")),
            });
            let back = self.scheme.has_base("label.bgcolor");
            (
                color,
                back.then(|| self.color(Some("label.bgcolor"))).flatten(),
            )
        };
        out.look.color = Some(color.unwrap_or(WHITE));
        self.paint(d, out, back);
        out.inset = (d.get("textinsetx").is_some() || d.get("textinsety").is_some())
            .then(|| [d.whole("textinsetx", 0), d.whole("textinsety", 0)]);
        out.inset_scales = flag(d, "use_proportional_insets");
        out.upper = flag(d, "allcaps");
        if let Some(sub) = d.block("subimage") {
            let mut kid = Panel {
                name: "subimage".into(),
                class: "imagepanel".into(),
                ..Panel::default()
            };
            self.control(sub, &mut kid);
            out.kids.push(kid);
        }
    }

    /// Fills in a control of the class `out` names.
    fn control(&self, d: &Block, out: &mut Panel) {
        self.place(d, out);
        let draw = d.get("drawcolor").or(d.get("drawcolor_override"));
        let draw = || Some(self.color(draw).unwrap_or(WHITE));
        match out.class.as_str() {
            c if LABELS.contains(&c) || BUTTONS.contains(&c) => self.label(d, out),
            "imagepanel" | "ctfclassimage" => {
                out.kind = Kind::Image;
                out.look.picture = material(d.get("image"));
                out.look.color = draw();
                out.fit = flag(d, "scaleimage");
                out.fill = self.color(d.get("fillcolor")).filter(|c| c[3] > 0);
                self.paint(d, out, None);
            }
            "ctfimagepanel" | "scalableimagepanel" => {
                out.kind = Kind::Image;
                let red = d.get("teambg_2").filter(|t| !t.is_empty());
                let team = red.filter(|_| out.class == "ctfimagepanel");
                out.look.picture = material(team.or(d.get("image")));
                out.look.color = draw();
                out.fit = true;
                out.slices = Some(slices(d)).filter(|s| s[0] > 0.0 && s[1] > 0.0);
                self.paint(d, out, None);
            }
            "ciconpanel" => {
                out.kind = Kind::Image;
                out.fit = true;
                out.look.color = Some(self.color(d.get("iconcolor")).unwrap_or(WHITE));
                if let Some((file, crop)) = self.icon(d.get("icon").unwrap_or_default()) {
                    out.look.picture = Some(file);
                    out.crop = Some(crop).filter(|c| c[2] > 0 && c[3] > 0);
                }
            }
            c if MODELS.contains(&c) => {
                out.kind = Kind::Model;
                let soldier = d.block("customclassdata").and_then(|b| b.block("soldier"));
                let places = [soldier, d.block("model"), Some(d)];
                let value = |key: &str, or: f64| {
                    let found = places.iter().flatten().find_map(|b| b.get(key));
                    number(found, or)
                };
                out.camera = Some(Camera {
                    fov: value("fov", 54.0),
                    angles: ["angles_x", "angles_y", "angles_z"].map(|k| value(k, 0.0)),
                    origin: [
                        value("origin_x", 110.0),
                        value("origin_y", 5.0),
                        value("origin_z", 5.0),
                    ],
                });
                self.paint(d, out, None);
            }
            _ => self.paint(d, out, None),
        }
        for (name, block) in d.blocks() {
            let control = block
                .get("controlname")
                .or(block.get("fieldname"))
                .is_some();
            if control && !SETTINGS.contains(&name) && !name.starts_with("if_") {
                out.kids.push(self.panel(name, block, None));
            }
        }
    }

    fn panel(&self, name: &str, d: &Block, class: Option<&str>) -> Panel {
        let class = d.get("controlname").or(class).unwrap_or_default();
        let mut out = Panel {
            name: name.into(),
            class: class.trim().to_lowercase(),
            ..Panel::default()
        };
        self.control(d, &mut out);
        out
    }

    /// A HUD element: its box from the layout file, its parts from a file of its
    /// own, where an entry with the element's name speaks about the element itself.
    /// `made` are images the game adds without the file saying so.
    fn element(
        &self,
        name: &str,
        layout: Option<&Block>,
        file: &Block,
        made: &[&str],
    ) -> (Panel, Block) {
        let mut d = layout.cloned().unwrap_or_default();
        if let Some(own) = file.block(name) {
            for (key, node) in own.entries() {
                d.put(key.clone(), node.clone());
            }
        }
        let mut out = Panel {
            name: name.into(),
            ..Panel::default()
        };
        self.place(&d, &mut out);
        out.look.visible = Some(true);
        self.paint(&d, &mut out, None);
        for (key, block) in file.blocks() {
            let class = made.contains(&key).then_some("imagepanel");
            if key != name && (class.is_some() || block.get("controlname").is_some()) {
                out.kids.push(self.panel(key, block, class));
            }
        }
        (out, d)
    }

    /// The box of a HUD element that holds other elements. `own` is what its own file says.
    fn holder(&self, name: &str, own: Option<&Block>) -> Option<Box<Panel>> {
        let layers = [self.layout.block(name), own];
        layers.iter().any(Option::is_some).then(|| {
            let mut out = Panel {
                name: name.into(),
                ..Panel::default()
            };
            for d in layers.into_iter().flatten() {
                self.place(d, &mut out);
            }
            out.look.visible = None;
            Box::new(out)
        })
    }

    pub fn health(&self) -> Panel {
        let file = self.resource("hudplayerhealth.res", &[]);
        let made = [
            "playerstatushealthimage",
            "playerstatushealthimagebg",
            "playerstatushealthbonusimage",
            "buildingstatushealthimagebg",
        ];
        let (mut out, d) = self.element("hudplayerhealth", None, &file, &made);
        out.parent = self.holder("hudplayerstatus", None);
        out.health = Some(Health {
            grow: d.whole("healthbonusposadj", 25).clamp(-500, 500),
            warn: d.number("healthdeathwarning", 0.49).clamp(0.0, 1.0),
            color: self
                .color(d.get("healthdeathwarningcolor"))
                .unwrap_or([255, 0, 0, 255]),
        });
        for kid in &mut out.kids {
            kid.every(&mut |p| match p.name.as_str() {
                "playerstatushealthimage" => {
                    p.kind = Kind::Fill;
                    p.look.picture = Some("hud/health_color".into());
                }
                "playerstatushealthimagebg" => p.look.visible = Some(true),
                "playerstatushealthbonusimage" => p.when = Some(When::Health),
                "playerstatushealthvalue" | "playerstatusmaxhealthvalue" => {}
                name => {
                    // Bleeding, milk and the like, and what only a building shows.
                    let status = name.starts_with("playerstatus")
                        && [
                            "_",
                            "bleed",
                            "hookbleed",
                            "milk",
                            "gas",
                            "marked",
                            "slowed",
                            "parachute",
                        ]
                        .iter()
                        .any(|s| name["playerstatus".len()..].starts_with(s));
                    if p.kind == Kind::Image && (status || name == "buildingstatushealthimagebg") {
                        p.look.visible = Some(false);
                    }
                }
            });
        }
        self.animate(
            &mut out,
            &["hudhealthbonuspulsestop", "hudhealthdyingpulsestop"],
            &[
                ("low", "hudhealthdyingpulse"),
                ("over", "hudhealthbonuspulse"),
            ],
        );
        self.lead(&mut out);
        out
    }

    pub fn ammo(&self) -> Panel {
        let file = self.resource("hudammoweapons.res", &[]);
        let layout = self.layout.block("hudweaponammo");
        let (mut out, _) = self.element("hudweaponammo", layout, &file, &[]);
        for kid in &mut out.kids {
            kid.when = match kid.name.trim_end_matches("shadow") {
                "ammoinclip" | "ammoinreserve" => Some(When::Clip),
                "ammonoclip" => Some(When::NoClip),
                "hudweaponlowammoimage" => Some(When::LowAmmo),
                _ => continue,
            };
        }
        self.animate(
            &mut out,
            &["hudlowammopulsestop"],
            &[("low", "hudlowammopulse")],
        );
        self.lead(&mut out);
        out
    }

    pub fn class(&self) -> Panel {
        let file = self.resource("hudplayerclass.res", &[]);
        let (mut out, _) = self.element("hudplayerclass", None, &file, &[]);
        out.parent = self.holder("hudplayerstatus", None);
        for kid in &mut out.kids {
            match kid.name.as_str() {
                "playerstatusclassimage"
                | "playerstatusspyimage"
                | "playerstatusspyoutlineimage"
                | "playerstatusclassimagebg"
                | "carryingweapon" => kid.look.visible = Some(false),
                "classmodelpanel" | "classmodelpanelbg" => kid.look.visible = Some(true),
                _ => {}
            }
        }
        self.lead(&mut out);
        out
    }

    /// The game sets this element's place and size itself: the middle of the bottom
    /// of the screen, counted from the element it is in.
    pub fn points(&self) -> Panel {
        let d = self.layout.block("hudcontrolpointicons");
        let d = d.cloned().unwrap_or_default();
        let status = self.resource("hudobjectivestatus.res", &[]);
        let mut out = Panel {
            name: "hudcontrolpointicons".into(),
            parent: self.holder("hudobjectivestatus", status.block("hudobjectivestatus")),
            ..Panel::default()
        };
        let file = self.resource("controlpointicon.res", &[]);
        let (mut icon, _) = self.element("controlpointicon", None, &file, &[]);
        let busy = [
            "capnumplayers",
            "cptimerlabel",
            "cptimerbg",
            "countdown",
            "overlayimage",
            "capplayerimage",
        ];
        icon.kids.retain(|k| !busy.contains(&k.name.as_str()));
        let mut pictures = BTreeMap::new();
        for owner in ["blu", "red", "neutral"] {
            for state in ["", "_locked"] {
                let name = format!("{owner}{state}");
                pictures.insert(name.clone(), format!("sprites/obj_icons/icon_obj_{name}"));
            }
        }
        out.points = Some(Points {
            gap: [
                d.number("separator_width", 7.0),
                d.number("separator_height", 9.0),
            ],
            off: d.number("height_offset", 0.0),
            icon: Box::new(icon),
            pictures,
            tex: BTreeMap::new(),
        });
        out
    }

    pub fn timer(&self) -> Panel {
        let file = self.resource("hudmatchstatus.res", &MATCH);
        let layout = self.layout.block("hudmatchstatus");
        let (mut out, _) = self.element("hudmatchstatus", layout, &file, &[]);
        let mut kids = std::mem::take(&mut out.kids);
        kids.retain(|k| !OTHER_MATCH_PARTS.contains(&k.name.as_str()) && k.name != "teamstatus");
        for kid in &mut kids {
            if kid.name == "objectivestatustimepanel" {
                self.clock(kid, file.block("objectivestatustimepanel"));
            }
        }
        out.kids = kids;
        out.lead = Some("objectivestatustimepanel".into());
        let outer = file.block("roundcounter");
        let rounds = answered(self.resource("hudroundcounter.res", &MATCH), outer);
        let (mut counter, _) = self.element("roundcounter", None, &rounds, &[]);
        if let Some(d) = outer {
            self.place(d, &mut counter);
        }
        out.kids.push(counter);
        if let Some(d) = file.block("teamstatus") {
            out.kids.push(self.team(d));
        }
        out
    }

    fn clock(&self, out: &mut Panel, outer: Option<&Block>) {
        out.look.visible = Some(true);
        let file = answered(self.resource("hudobjectivetimepanel.res", &MATCH), outer);
        let (own, _) = self.element("objectivestatustimepanel", None, &file, &[]);
        out.kids = own.kids;
        for kid in &mut out.kids {
            match kid.name.as_str() {
                "timepanelvalue" => kid.text = Some("%timer%".into()),
                "timepanelbg" => kid.look.picture = Some("hud/objectives_timepanel_red_bg".into()),
                name => {
                    let other = [
                        "waitingforplayers",
                        "overtime",
                        "suddendeath",
                        "setup",
                        "servertimelimit",
                    ];
                    if other.iter().any(|o| name.starts_with(o)) {
                        kid.look.visible = Some(false);
                    }
                }
            }
        }
    }

    fn team(&self, d: &Block) -> Panel {
        let mut out = Panel {
            name: "teamstatus".into(),
            kind: Kind::Team,
            ..Panel::default()
        };
        self.place(d, &mut out);
        out.look.visible = Some(true);
        let empty = Block::default();
        let one = d.block("playerpanels_kv").unwrap_or(&empty);
        let row = |n: u8, grow: &str, from: &str, back: &str| Row {
            grow: d
                .get(&format!("team{n}_grow_dir"))
                .unwrap_or(grow)
                .to_lowercase(),
            from: d
                .get(&format!("team{n}_base_x"))
                .unwrap_or(from)
                .to_lowercase(),
            span: d.number(&format!("team{n}_max_expand"), 133.0),
            back: self.color(one.get(back)).unwrap_or_default(),
        };
        let mut panel = self.panel("player", one, None);
        let states = [
            "overhealbar",
            "healthicon",
            "readybg",
            "readyimage",
            "deathpanel",
            "skullpanel",
        ];
        panel.kids.retain(|k| match k.name.as_str() {
            "classimage" | "classimagebg" | "healthbar" => true,
            name => k.kind != Kind::Label && k.shown() && !states.contains(&name),
        });
        out.team = Some(Team {
            max: d.number("max_size", 19.0),
            gap: [d.number("6v6_gap", 4.0), d.number("12v12_gap", 1.0)],
            blu: row(1, "west", "c-45", "color_portrait_bg_blue"),
            red: row(2, "east", "c47", "color_portrait_bg_red"),
            bar: self
                .color(one.get("color_bar_health_high"))
                .unwrap_or([84, 191, 58, 255]),
            pictures: PORTRAITS
                .iter()
                .map(|c| (c.to_string(), format!("vgui/class_portraits/{c}_alpha")))
                .collect(),
            tex: BTreeMap::new(),
            panel: Box::new(panel),
        });
        out
    }

    /// Works the animation events into the parts: `rest` at once, the others
    /// under the state they belong to.
    fn animate(&self, root: &mut Panel, rest: &[&str], states: &[(&str, &str)]) {
        let mut apply = |looks: Looks, state: Option<&str>| {
            let mut changes: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
            for ((panel, what), value) in looks {
                changes.entry(panel).or_default().push((what, value));
            }
            root.every(&mut |p| {
                // The first panel with a name is the one the game finds.
                let Some(list) = changes.remove(&p.name) else {
                    return;
                };
                let mut look = Look::default();
                for (what, value) in list {
                    self.change(p, &mut look, &what, &value);
                }
                match state {
                    None => p.look.put(&look),
                    Some(state) => p.on.entry(state.into()).or_default().put(&look),
                }
            });
        };
        for event in rest {
            apply(self.animations.after(event), None);
        }
        for (state, event) in states {
            apply(self.animations.during(event), Some(state));
        }
    }

    fn change(&self, panel: &Panel, look: &mut Look, what: &str, value: &str) {
        let word = || Some(value.trim().to_lowercase());
        let pair = || {
            let mut parts = value.split_whitespace().map(str::to_lowercase);
            Some((parts.next()?, parts.next()?))
        };
        match what {
            "visible" => look.visible = Some(number(Some(value), 0.0) != 0.0),
            "alpha" => look.alpha = Some(number(Some(value), 0.0).clamp(0.0, 255.0) as u8),
            "fgcolor" if panel.kind == Kind::Label => {
                look.color = Some(self.color(Some(value)).unwrap_or(WHITE));
            }
            "bgcolor" => look.back = Some(self.color(Some(value)).unwrap_or_default()),
            "position" => {
                if let Some((x, y)) = pair() {
                    (look.x, look.y) = (Some(x), Some(y));
                }
            }
            "size" => {
                if let Some((w, h)) = pair() {
                    (look.w, look.h) = (Some(w), Some(h));
                }
            }
            "xpos" => look.x = word(),
            "ypos" => look.y = word(),
            "wide" => look.w = word(),
            "tall" => look.h = word(),
            "font" => look.font = self.scheme.font(&self.reader, Some(value)),
            "image" | "texture" => look.picture = material(Some(value)),
            _ => {}
        }
    }

    fn lead(&self, root: &mut Panel) {
        let fills = |p: &Panel| {
            let whole =
                |t: &Option<String>| t.as_deref().is_some_and(|t| t.starts_with(['f', 'p']));
            whole(&p.look.w) || whole(&p.look.h)
        };
        let drawn = |p: &&Panel| p.kind != Kind::Panel || p.look.back.is_some();
        // HUDs put what they don't want far off the screen.
        let parked = |p: &Panel| {
            let far = |t: &Option<String>| position(t.as_deref(), 0.0, WIDE).abs() > OUT_OF_SIGHT;
            far(&p.look.x) || far(&p.look.y)
        };
        let sized = |p: &Panel| {
            let has = |t: &Option<String>| {
                let digits = |c: char| ('1'..='9').contains(&c);
                t.as_deref().is_some_and(|t| t.contains(digits))
            };
            has(&p.look.w) && has(&p.look.h)
        };
        let mut kids = root
            .kids
            .iter()
            .filter(|k| k.can_show() && sized(k) && !fills(k) && !parked(k));
        let always = |p: &Panel| p.shown() || matches!(p.when, Some(When::Clip | When::NoClip));
        let first = kids.clone().find(|k| drawn(k) && always(k));
        root.lead = first.or_else(|| kids.next()).map(|k| k.name.clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_words_by_their_names() {
        let file = "\"lang\" { \"Tokens\" { \"TF_A\" \"First\" \"tf_a\" \"Second\"\n\"TF_B\"\t\"say \"TF_C\" { \"\" } }";
        let names = ["#TF_a", "#tf_A", "#TF_B", "#TF_C", "#none"];
        let found = words(file, &names.map(String::from).into());
        let get = |name: &str| found.get(name).map(String::as_str);
        assert_eq!((get("#TF_a"), get("#tf_A")), (Some("First"), Some("First")));
        assert_eq!((get("#TF_B"), get("#TF_C")), (Some("say "), None));
        assert_eq!(get("#none"), None);
    }

    #[test]
    fn many_names_are_found_in_one_go() {
        let file: String = (0..100_000)
            .map(|n| format!("\"W{n}\" \"{n}\"\n"))
            .collect();
        let names: BTreeSet<String> = (0..50_000).map(|n| format!("#w{n}")).collect();
        let found = words(&file, &names);
        assert_eq!((found.len(), found["#w49999"].as_str()), (50_000, "49999"));
    }

    #[test]
    fn the_file_around_a_part_has_the_last_word() {
        let files = GameFiles::default();
        let parse = |text: &str| Reader::new(&files).parse(text);
        let file = parse("a { x 1 y 1 z 1 } b { x 1 }");
        let outer = parse("v 1 c { x 5 } a { x 2 y 2 } b 7 a { x 3 }");
        let out = answered(file, Some(&outer));
        let a = out.block("a").unwrap();
        assert_eq!(
            (a.get("x"), a.get("y"), a.get("z")),
            (Some("3"), Some("2"), Some("1"))
        );
        let names: Vec<&str> = out.entries().iter().map(|(k, _)| &**k).collect();
        assert_eq!(names, ["a", "b", "c"]);
        assert_eq!(out.block("b").unwrap().get("x"), Some("1"));

        let wide: String = (0..50_000).map(|n| format!("k{n} 1 ")).collect();
        let file = parse(&format!("a {{ {wide} }}"));
        let out = answered(file, Some(&parse(&"a { x 1 } ".repeat(50_000))));
        assert_eq!(out.block("a").unwrap().entries().len(), 50_001);
    }
}
