/**
 * Car, plane, ship and train silhouettes for deck.gl's IconLayer, drawn once onto a canvas. All
 * point north; the layers turn them to the heading. The car is a mask (tinted like the person
 * driving); the others keep their own colours. The jet is drawn from its right half, mirrored.
 */
const CELL = 64;

type Pt = [number, number];

function mirrored(right: Pt[]): Pt[] {
  const left = right
    .slice()
    .reverse()
    .map(([x, y]) => [CELL - x, y] as Pt);
  return [...right, ...left];
}

const JET = mirrored([
  [32, 3], [33.7, 3.9], [34.8, 6], [35.2, 9], [35.2, 22], [58, 35.2], [58, 39], [35.2, 33.5],
  [35.2, 46.5], [43.5, 52.6], [43.5, 56], [34.2, 53.8], [32, 59],
]);

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

let atlas: string | null = null;

/** The atlas image (a data URL) and where each icon sits in it. */
export function vehicleAtlas() {
  if (!atlas) {
    const cv = document.createElement('canvas');
    cv.width = CELL * 5;
    cv.height = CELL;
    const c = cv.getContext('2d')!;
    // Car, seen from above: body, then windscreen and rear window let some of the map through.
    c.fillStyle = '#fff';
    roundRect(c, 21, 4, 22, 56, 7);
    c.fill();
    c.globalCompositeOperation = 'destination-out';
    c.fillStyle = 'rgba(0,0,0,0.55)';
    roundRect(c, 24, 17, 16, 9, 3);
    c.fill();
    roundRect(c, 24.5, 45, 15, 6, 2.5);
    c.fill();
    c.globalCompositeOperation = 'source-over';
    // The car's dark outline, drawn under it so it stands out on any ground.
    c.fillStyle = 'rgba(6, 9, 16, 0.9)';
    roundRect(c, CELL * 2 + 18, 1, 28, 62, 9);
    c.fill();
    // Plane: white with a dark outline, so it reads over land and sea.
    c.save();
    c.translate(CELL, 0);
    c.beginPath();
    JET.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
    c.fillStyle = '#f4f8ff';
    c.strokeStyle = 'rgba(8, 11, 18, 0.9)';
    c.lineWidth = 3;
    c.lineJoin = 'round';
    c.stroke();
    c.fill();
    c.fillStyle = '#f4f8ff';
    c.fillRect(42.2, 24.8, 3.6, 6.4);
    c.fillRect(18.2, 24.8, 3.6, 6.4);
    c.restore();
    // Ship: a white hull, bow up, with containers stacked on deck and the bridge at the stern.
    c.save();
    c.translate(CELL * 3, 0);
    c.beginPath();
    c.moveTo(32, 2);
    c.quadraticCurveTo(43, 10, 43, 20);
    c.lineTo(43, 58);
    c.quadraticCurveTo(43, 62, 39, 62);
    c.lineTo(25, 62);
    c.quadraticCurveTo(21, 62, 21, 58);
    c.lineTo(21, 20);
    c.quadraticCurveTo(21, 10, 32, 2);
    c.closePath();
    c.fillStyle = '#eef3fb';
    c.strokeStyle = 'rgba(8, 11, 18, 0.9)';
    c.lineWidth = 3;
    c.lineJoin = 'round';
    c.stroke();
    c.fill();
    const boxes = ['#e8833a', '#2f9bb5', '#c9473f', '#3f7d4e', '#e8833a', '#2f9bb5'];
    boxes.forEach((col, i) => {
      c.fillStyle = col;
      c.fillRect(24.5, 15 + i * 5.6, 15, 4.6);
    });
    c.fillStyle = '#26324a';
    c.fillRect(24, 50, 16, 7);
    c.restore();
    // Train: a long yellow unit, nose up, the carriages' joins and the cab's windscreen dark.
    c.save();
    c.translate(CELL * 4, 0);
    c.fillStyle = 'rgba(8, 11, 18, 0.9)';
    roundRect(c, 23.5, 0.5, 17, 63, 7);
    c.fill();
    c.fillStyle = '#ffd34d';
    roundRect(c, 25.5, 2.5, 13, 59, 5.5);
    c.fill();
    c.fillStyle = 'rgba(8, 11, 18, 0.85)';
    roundRect(c, 27.5, 5, 9, 5, 2);
    c.fill();
    c.fillRect(25.5, 25, 13, 1.6);
    c.fillRect(25.5, 43, 13, 1.6);
    c.restore();
    atlas = cv.toDataURL();
  }
  return {
    atlas,
    mapping: {
      car: { x: 0, y: 0, width: CELL, height: CELL, mask: true },
      plane: { x: CELL, y: 0, width: CELL, height: CELL, mask: false },
      carOutline: { x: CELL * 2, y: 0, width: CELL, height: CELL, mask: false },
      ship: { x: CELL * 3, y: 0, width: CELL, height: CELL, mask: false },
      train: { x: CELL * 4, y: 0, width: CELL, height: CELL, mask: false },
    },
  };
}
