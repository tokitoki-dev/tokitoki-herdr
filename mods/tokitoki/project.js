// The project a terminal's folder is filed under, wherever that folder is.
//
// On this computer the CLI decides, as it does for every editor: it reads the
// disk around the folder. A folder on another machine (a Herdr space with a
// `machine`) is not on this disk, so the same rules are applied here, reading
// that machine's files through Herdr (`readTextFile` with `on`). Nothing is
// run there: no shell, no git. The rules are the CLI's
// (tokitoki-cli internal/project), first answer wins:
//
//   1. the nearest `.tokitoki` file above the folder: its first line names
//      the project (`{project}` stands for the repository's name; empty
//      names the folder holding the file), its second pins the branch;
//   2. the nearest git checkout: a `.git` folder is one, named after its
//      folder; a `.git` file points at a worktree's git directory, whose
//      `commondir` leads to the repository it takes its name from (a
//      submodule's has none: it is named after its own folder);
//   3. the folder itself.
//
// Left out, as nobody has asked: Mercurial and Subversion checkouts, and the
// CLI's rule that a dotfiles repository at the home folder owns only home.

import { readTextFile } from "herdr";
import { projectOf as cliProjectOf } from "./data.js";

const IDENTITY = ".tokitoki";
const PLACEHOLDER = "{project}";

// Answers by place key, as promises, so a lookup already under way is shared.
// A failed one is forgotten, to be asked again next time. `names` holds the
// ones that came, for a caller that must not wait (nameOf).
const known = new Map();
const names = new Map();

// { name, root, branch } for a place ({ machine, cwd, key }, track.js whereAt).
// `root` is the folder the project lives in and `branch` one a `.tokitoki`
// pins, both for remote places only: there the heartbeat has to carry what
// the CLI cannot find out itself.
export function projectOf(cmd, place) {
  let answer = known.get(place.key);
  if (!answer) {
    answer = place.machine
      ? remote(place.machine, place.cwd)
      : cliProjectOf(cmd, place.cwd).then((name) => ({ name, root: null, branch: null }));
    answer.then((project) => names.set(place.key, project.name), () => known.delete(place.key));
    known.set(place.key, answer);
  }
  return answer;
}

// The name already found for a place, or null while none has come. A read on
// another machine can take seconds, and nothing bounds one that never ends:
// the strip uses this so that it never waits on one.
export function nameOf(place) {
  return names.get(place.key) ?? null;
}

// One folder at a time from the terminal's up to the root, its few reads
// together: Herdr runs at most 16 reads and execs at once across every mod,
// and one lookup holds at most three. The walk ends at the nearest
// `.tokitoki`, or at the checkout too when that file's name needs the
// repository's. A read that fails (the machine went away) fails the whole
// lookup; one that finds nothing is null.
async function remote(on, cwd) {
  const p = paths(cwd);
  const read = (dir, name) => readTextFile(p.join(dir, name), { on });
  let repo = null;
  let marked = null;
  for (const dir of p.up(cwd)) {
    const [identity, head, dotGit] = await Promise.all([
      marked ? null : read(dir, IDENTITY),
      repo ? null : read(dir, ".git/HEAD"),
      repo ? null : read(dir, ".git"),
    ]);
    if (!repo && (head !== null || isPointer(dotGit))) repo = { dir, dotGit };
    if (!marked && identity !== null) marked = { dir, identity };
    // Done once nothing above can change the answer: `{project}` still
    // needs the checkout, wherever above it is.
    if (marked && (repo || !marked.identity.includes(PLACEHOLDER))) break;
  }

  const repoName = repo ? await checkoutName(on, p, repo) : null;
  if (marked) {
    const [line = "", branch = ""] = lines(marked.identity);
    const folder = p.base(marked.dir);
    const name = line.replaceAll(PLACEHOLDER, repoName ?? folder).trim() || folder;
    return { name, root: marked.dir, branch: branch || null };
  }
  if (repo) return { name: repoName, root: repo.dir, branch: null };
  return { name: p.base(cwd), root: cwd, branch: null };
}

const isPointer = (text) => text !== null && text.trimStart().startsWith("gitdir:");

// A checkout's name: its folder's, unless its .git file leads to a
// repository shared by worktrees, whose name it then takes.
async function checkoutName(on, p, { dir, dotGit }) {
  if (!isPointer(dotGit)) return p.base(dir);
  const gitDir = p.resolve(dir, lines(dotGit)[0].slice("gitdir:".length).trim());
  const common = (lines(await readTextFile(p.join(gitDir, "commondir"), { on }) ?? "")[0] ?? "").trim();
  if (!common) return p.base(dir);
  // repo.git is "repo"; a bare `.git` or `.bare` is named after its folder.
  const shared = p.resolve(gitDir, common);
  const name = p.base(shared).replace(/\.git$/, "");
  return !name || name.startsWith(".") ? p.base(p.parent(shared)) : name;
}

// The file's lines, without a byte-order mark, carriage returns or the
// spaces around them.
function lines(text) {
  return text.replace(/^\ufeff/, "").split("\n").map((l) => l.trim());
}

// Path arithmetic for the other machine's paths, which need not be this
// computer's kind: `C:\Users\x` on Windows, `/home/x` everywhere else.
//
// A path is kept as its parts: ["home", "x"] is /home/x, ["C:", "Users"] is
// C:\Users. The drive is a part like any other, except that nothing climbs
// above it, so both kinds of root are the same case: `floor` parts deep.
function paths(sample) {
  const windows = /^[A-Za-z]:[\\/]/.test(sample);
  const sep = windows ? "\\" : "/";
  const floor = windows ? 1 : 0;
  const isAbs = (path) => (windows ? /^[A-Za-z]:[\\/]/.test(path) : path.startsWith("/"));
  const parts = (path) => path.split(/[\\/]+/).filter(Boolean).reduce((out, part) => {
    if (part === "..") out.splice(Math.max(floor, out.length - 1));
    else if (part !== ".") out.push(part);
    return out;
  }, []);
  const make = (p) => (windows ? p.join(sep) + (p.length === 1 ? sep : "") : sep + p.join(sep));
  return {
    join: (dir, name) => make(parts(`${dir}/${name}`)),
    resolve: (base, path) => make(parts(isAbs(path) ? path : `${base}/${path}`)),
    base: (path) => parts(path).at(-1) ?? path,
    parent: (path) => make(parts(path).slice(0, -1)),
    // The folder and every one above it, nearest first.
    up: (path) => parts(path).map((_, i, all) => make(all.slice(0, all.length - i)))
      .concat(floor ? [] : [sep]),
  };
}
