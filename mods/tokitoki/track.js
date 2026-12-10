// Time spent in Herdr's terminals, as heartbeats: what the editor plugins
// send for a file, sent here for the folder of the terminal someone is using.
//
// Herdr raises no events; a mod is drawn again whenever its live data
// changes, and that data includes each terminal's foreground program. So
// activity is a change in the footprint of the focused terminal:
//
//   · another terminal took focus,
//   · its folder changed (cd),
//   · a program started or finished in it (the foreground pid),
//   · an agent in it was given a turn (the core counts them),
//   · Herdr came back to the front.
//
// Keystrokes and what is on screen are never seen; the mod cannot see them,
// and should not. Time spent typing into one long-running program (an editor
// open for an hour) is therefore only covered between such changes — the
// same gap the VS Code extension has for its terminal.
//
// Terminals on other machines (a space with a `machine`) count the same way:
// Herdr reports their folder, program and turns like any other. Only their
// project is found differently, by reading that machine's files (project.js),
// as the CLI here cannot. `ssh` typed into a terminal here is one program in
// a local folder: Herdr cannot see past it.

import { focused, panes, spaces, terminals, window } from "herdr";
import { heartbeat } from "./data.js";
import { projectOf } from "./project.js";

// One heartbeat per folder and category per interval, unless either changes:
// the VS Code extension's rule (tokitoki-vscode/src/throttler.ts).
const THROTTLE_MS = 2 * 60 * 1000;

// Where the focused terminal is: { machine, cwd, key }, `machine` null for
// this computer, `key` telling one place from another. Null without a folder.
export function whereAt() {
  const f = focused();
  if (!f?.cwd) return null;
  const machine = spaces().find((s) => s.id === f.space)?.machine ?? null;
  return { machine, cwd: f.cwd, key: `${machine ?? ""}\0${f.cwd}` };
}

// What someone at the focused terminal leaves behind, or null when nobody is
// at a terminal (Herdr in the back, a mod pane focused).
function footprint() {
  const where = whereAt();
  const address = focused()?.terminal;
  if (!where || !address || !window()?.active) return null;
  const t = terminals().find((x) => x.address === address);
  return {
    key: [address, where.key, t?.foreground?.pid ?? "", t?.turn ?? 0].join("\0"),
    where,
    // An agent's terminal is time spent with the agent; anything else is the
    // same coding an editor reports.
    category: t?.status ? "ai coding" : "coding",
  };
}

// Module state, shared by every copy of the mod: two strips on screen still
// see one person, and send one heartbeat.
let seen = null;
let sent = { key: "", at: 0 };

// Called on every render of the strip. Cheap when nothing changed.
export function track(cmd) {
  const now = footprint();
  const moved = now && now.key !== seen;
  seen = now?.key ?? null;
  if (!moved) return;

  const at = Date.now();
  const key = `${now.category}\0${now.where.key}`;
  if (key === sent.key && at - sent.at < THROTTLE_MS) return;
  sent = { key, at };

  const { machine, cwd } = now.where;
  const beat = { folder: cwd, category: now.category, at };
  if (!machine) return heartbeat(cmd, beat);
  // The branch the terminal is on, as Herdr reads it there, unless a
  // `.tokitoki` pins one. A lookup that fails (the machine went away) drops
  // this sample and takes back its place in the throttle, so the next change
  // there asks again rather than waiting out the interval.
  const branch = panes().find((p) => p.pane === focused()?.pane)?.branch ?? null;
  projectOf(cmd, now.where)
    .then((project) => heartbeat(cmd, { ...beat, project: { ...project, branch: project.branch ?? branch } }))
    .catch(() => { if (sent.key === key && sent.at === at) sent = { key: "", at: 0 }; });
}
