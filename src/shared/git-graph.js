export const GRAPH_COLORS = [
  "#5b8def",
  "#3fae6a",
  "#e3814f",
  "#8b7cf6",
  "#d9649a",
  "#22a99a",
];

function parseDecorations(raw) {
  if (!raw || !raw.trim()) return [];
  const refs = [];
  for (const part of raw.split(",")) {
    const item = part.trim();
    if (!item) continue;
    if (item === "HEAD" || item.endsWith("/HEAD")) continue;
    if (item.startsWith("HEAD -> ")) {
      refs.push({ kind: "head", label: item.slice(8).trim(), isHead: true });
    } else if (item.startsWith("tag: ")) {
      refs.push({ kind: "tag", label: item.slice(5).trim(), isHead: false });
    } else if (item.includes("/")) {
      refs.push({ kind: "remote", label: item, isHead: false });
    } else {
      refs.push({ kind: "branch", label: item, isHead: false });
    }
  }
  return refs;
}

export function parseGitGraphLog(stdout) {
  const lines = String(stdout ?? "").replace(/\r\n/g, "\n").split("\n").filter(Boolean);
  const commits = [];
  for (const line of lines) {
    const parts = line.split("\t");
    if (parts.length < 7) continue;
    const [sha, shortSha, parentStr, decStr, author, when, ...subjectParts] = parts;
    const parents = parentStr.trim() ? parentStr.trim().split(/\s+/) : [];
    const refs = parseDecorations(decStr);
    commits.push({
      sha: sha.trim(),
      shortSha: shortSha.trim(),
      parents,
      refs,
      author: author.trim(),
      when: when.trim(),
      subject: subjectParts.join("\t").trim(),
    });
  }
  return commits;
}

export function layoutGitGraph(commits) {
  let lanes = [];
  let laneColors = [];
  let colorSeq = 0;

  const allocColor = () => GRAPH_COLORS[colorSeq++ % GRAPH_COLORS.length];
  const allocLane = (sha, preferredColor = null) => {
    const free = lanes.indexOf(null);
    if (free >= 0) {
      lanes[free] = sha;
      laneColors[free] = preferredColor ?? allocColor();
      return free;
    }
    lanes.push(sha);
    laneColors.push(preferredColor ?? allocColor());
    return lanes.length - 1;
  };

  return commits.map((commit) => {
    let col = lanes.indexOf(commit.sha);
    if (col < 0) {
      col = allocLane(commit.sha);
    }
    const nodeColor = laneColors[col] ?? allocColor();
    const isHead = commit.refs.some((r) => r.isHead);
    const isMerge = commit.parents.length > 1;

    // Top half incoming verticals
    const topColors = new Map();
    for (let k = 0; k < lanes.length; k++) {
      if (lanes[k] !== null) topColors.set(k, laneColors[k]);
    }

    const hConns = [];

    // Collapse any duplicate lanes waiting for this same commit
    for (let k = 0; k < lanes.length; k++) {
      if (k !== col && lanes[k] === commit.sha) {
        hConns.push({ fromCol: k, toCol: col, color: laneColors[k], half: "top" });
        lanes[k] = null;
      }
    }

    // Assign parents for bottom half
    if (commit.parents.length === 0) {
      lanes[col] = null;
    } else {
      const p0 = commit.parents[0];
      const existingP0 = lanes.indexOf(p0);
      if (existingP0 >= 0 && existingP0 !== col) {
        hConns.push({ fromCol: col, toCol: existingP0, color: nodeColor, half: "bottom" });
        lanes[col] = null;
      } else {
        lanes[col] = p0;
        laneColors[col] = nodeColor;
      }

      for (let pi = 1; pi < commit.parents.length; pi++) {
        const p = commit.parents[pi];
        let pCol = lanes.indexOf(p);
        if (pCol < 0) {
          pCol = allocLane(p);
        }
        hConns.push({ fromCol: col, toCol: pCol, color: laneColors[pCol], half: "bottom" });
      }
    }

    const bottomColors = new Map();
    for (let k = 0; k < lanes.length; k++) {
      if (lanes[k] !== null) bottomColors.set(k, laneColors[k]);
    }

    const activeCols = Math.max(
      col + 1,
      topColors.size ? Math.max(...topColors.keys()) + 1 : 1,
      bottomColors.size ? Math.max(...bottomColors.keys()) + 1 : 1,
    );

    // Trim trailing nulls to keep future rows compact
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
      laneColors.pop();
    }

    return {
      commit,
      nodeCol: col,
      nodeColor,
      isMerge,
      isHead,
      maxCols: activeCols,
      topColors,
      bottomColors,
      hConns,
    };
  });
}
