const colors = [
  "#62ebce", "#92baff", "#ff9dc6", "#ffcf80",
  "#c6a2ff", "#a7e888", "#ff9986", "#77ddfa",
];

const x = lane => 14 + lane * 19;
const color = lane => colors[lane % colors.length];

function vacant(lanes) {
  const slot = lanes.indexOf(null);
  return slot < 0 ? lanes.length : slot;
}

function line(lane, start, end) {
  return `<path stroke="${color(lane)}" d="M${x(lane)} ${start}V${end}"/>`;
}

function curve(from, to, stroke) {
  return `<path stroke="${stroke}" d="M${x(from)} 17C${x(from)} 29 ${x(to)} 21 ${x(to)} 34"/>`;
}

function node(lane, merge) {
  const cx = x(lane);
  const dot = `<circle cx="${cx}" cy="17" r="${merge ? 6 : 4.5}" fill="${color(lane)}" stroke="#20232d" stroke-width="2"/>`;
  return merge ? dot + `<circle cx="${cx}" cy="17" r="2.8" fill="#20232d"/>` : dot;
}

// Each occupied lane names the commit expected at its lower edge.
// Keep slots stable across rows, reusing holes without shifting other branches.
export function graph(commits) {
  const lanes = [], centers=[];
  const bodies = commits.map(({ hash, parents }) => {
    const incoming = lanes.indexOf(hash);
    const current = incoming < 0 ? vacant(lanes) : incoming;
    lanes[current] = hash;
    centers.push(x(current))
    let paths = "";
    lanes.forEach((target, lane) => {
      if (target !== null && lane !== current) paths += line(lane, 0, 34);
    });
    if (incoming >= 0) paths += line(current, 0, 17);

    // Reserve the current slot through the fork, even when the first
    // parent already has a lane. Its edge joins that lane at the seam.
    const targets = [...new Set(parents)];
    targets.forEach((parent, index) => {
      const existing = lanes.indexOf(parent);
      const lane = existing >= 0 ? existing : index === 0 ? current : vacant(lanes);
      lanes[lane] = parent;
      paths += lane === current
        ? line(current, 17, 34)
        : curve(current, lane, color(existing >= 0 ? current : lane));
    });
    if (lanes[current] === hash) lanes[current] = null;
    return `<g fill="none" stroke-width="2.2" stroke-linecap="round">${paths}</g>${node(current, targets.length > 1)}`;
  });

  const width = Math.max(70, x(lanes.length - 1) + 14);
  const rows = bodies.map(body =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="34" viewBox="0 0 ${width} 34" aria-hidden="true">${body}</svg>`
  );
  return { width, rows, ...(rows.length ? {centers}: {}) };
}
