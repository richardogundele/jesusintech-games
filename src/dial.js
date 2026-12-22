// Draw the fixed scale once. Only the needle rotates while driving.
export function makeDial(el, max, step, unit, redline = max) {
  const angle = value => -128 + 256 * value / max;
  const point = (value, radius) => {
    const a = angle(value) * Math.PI / 180;
    return [80 + radius * Math.sin(a), 80 - radius * Math.cos(a)];
  };
  const arc = (from, to, colour) =>
    `<path d="M ${point(from, 74)} A74 74 0 ${angle(to) - angle(from) > 180 ? 1 : 0} 1 ${point(to, 74)}" fill="none" stroke="${colour}" stroke-width="3"/>`;
  let face = arc(0, redline, 'var(--rim)');
  if (redline < max) face += arc(redline, max, '#ff4747');
  let labels = '';
  for (let i = 0; i <= 5 * max / step; i++) {
    const value = i * step / 5;
    const major = i % 5 === 0;
    face += `<path d="M ${point(value, 70)} L ${point(value, major ? 62 : 66)}" stroke="${value >= redline && redline < max ? '#ff6666' : major ? 'white' : '#93aabc'}" stroke-width="${major ? 2 : 1}"/>`;
    if (major) {
      const [x, y] = point(value, 51);
      labels += `<text x="${x}" y="${y + 4}">${value}</text>`;
    }
  }
  el.innerHTML = `<svg viewBox="0 0 160 160" aria-hidden="true">
    ${face}<text x="80" y="104" class="dial-unit">${unit}</text>
    <path class="needle" d="M79 12 H81 L83 88 H77 Z"/>
    <g stroke="#0b111b" stroke-width="2" paint-order="stroke">${labels}</g>
    <circle cx="80" cy="80" r="7" stroke="#526071" fill="#101621"/>
  </svg>`;
  const needle = el.querySelector('.needle');
  let previous;
  return value => {
    const rotation = angle(Math.min(max, Math.max(0, value))).toFixed(1);
    if (rotation !== previous) needle.style.transform = `rotate(${rotation}deg)`;
    previous = rotation;
  };
}
