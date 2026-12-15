const colors = [
  "#18a9c2", "#448cff", "#ff9dc6", "#ffcf80",
  "#c6a2ff", "#a7e888", "#ff9986", "#77ddfa",
];

const x = lane => 14 + lane * 27;
const color = lane => colors[lane % colors.length];
export function branchHue(name) {
  let value = 2166136261;
  for (const char of name) value = Math.imul(value ^ char.codePointAt(0), 16777619);
  return (value >>> 0) % 360;
}
export function branchColor(hue) {
  return Number.isInteger(hue) && hue >= 0 && hue < 360 ? "hsl(" + hue + " 68% 52%)" : "";
}

function vacant(lanes) {
  const slot = lanes.indexOf(null);
  return slot < 0 ? lanes.length : slot;
}

function line(lane, start, end, stroke) {
  return `<path stroke="${stroke || color(lane)}" d="M${x(lane)} ${start}V${end}"/>`;
}

function curve(from, to, stroke) {
  return `<path stroke="${stroke}" d="M${x(from)} 17C${x(to)} 17 ${x(to)} 19 ${x(to)} 34"/>`;
}

function node(lane, merge, stroke) {
  const cx = x(lane);
  const dot = `<circle cx="${cx}" cy="17" r="${merge ? 6.3 : 4.2}" fill="${stroke}" stroke="#20232d" stroke-width="1.4"/>`;
  return dot;
}

// Each occupied lane names the commit expected at its lower edge.
// Keep slots stable across rows, reusing holes without shifting other branches.
export function graph(commits) {
  const lanes = [], tones = [], centers = [], laneColors = [];
  const bodies = commits.map(({ hash, parents, hue }) => {
    const incoming = lanes.indexOf(hash);
    const current = incoming < 0 ? vacant(lanes) : incoming;
    lanes[current] = hash;
    const stroke = branchColor(hue) || (incoming >= 0 ? tones[current] : color(current));
    tones[current] = stroke;
    centers.push(x(current));
    laneColors.push(stroke);
    const targets = [...new Set(parents)];
    // If a secondary lane already points at the first parent, fold that
    // lane into the primary track instead of moving the trunk to the right.
    const firstParentLane = lanes.indexOf(targets[0]);
    const fold = firstParentLane > current;
    if (fold) lanes[firstParentLane] = null;
    let paths = "";
    lanes.forEach((target, lane) => {
      if (target !== null && lane !== current) paths += line(lane, 0, 34, tones[lane]);
    });
    if (incoming >= 0) paths += line(current, 0, 17, stroke);

    if (fold) paths += `<path stroke="${tones[firstParentLane]}" d="M${x(firstParentLane)} 0C${x(firstParentLane)} 15 ${x(firstParentLane)} 17 ${x(current)} 17"/>`;
    // Keep remaining lanes stable through the fork.
    targets.forEach((parent, index) => {
      const existing = lanes.indexOf(parent);
      const lane = existing >= 0 ? existing : index === 0 ? current : vacant(lanes);
      lanes[lane] = parent;
      if (existing < 0) tones[lane] = lane === current ? stroke : color(lane);
      paths += lane === current
        ? line(current, 17, 34, stroke)
        : curve(current, lane, existing >= 0 ? stroke : tones[lane]);
    });
    if (lanes[current] === hash) lanes[current] = null;
    return `<g fill="none" stroke-width="2.2" stroke-linecap="round">${paths}</g>${node(current, targets.length > 1, stroke)}`;
  });

  const width = Math.max(70, x(lanes.length - 1) + 14);
  const rows = bodies.map(body =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="34" viewBox="0 0 ${width} 34" aria-hidden="true">${body}</svg>`
  );
  return { width, rows, ...(rows.length ? {centers, laneColors}: {}) };
}
