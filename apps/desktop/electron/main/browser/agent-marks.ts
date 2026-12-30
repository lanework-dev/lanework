// The refs of a page's controls, drawn on its picture (BE-81). On the pixels,
// here in main: the page is never drawn on, so it cannot know.
import type { PageBox } from "./agent-script";

/** A picture's pixels, four bytes each: blue, green, red, alpha. */
export interface Pixels {
  data: Buffer;
  width: number;
  height: number;
}

/** What a browser draws under a page: white, or this of the dark scheme. */
const DARK = 0x12;

/**
 * Put a browser's own canvas under what the page drew: a tab's picture is
 * clear where the page has no background, and black once it is a JPEG.
 *
 * @returns Whether anything was clear.
 */
export function drawCanvas({ data }: Pixels, dark: boolean): boolean {
  const under = dark ? DARK : 255;
  let clear = false;
  for (let at = 0; at < data.length; at += 4) {
    const alpha = data[at + 3] as number;
    if (alpha === 255) continue;
    clear = true;
    // The colours are multiplied by the alpha already.
    const rest = Math.round((under * (255 - alpha)) / 255);
    for (let one = at; one < at + 3; one += 1)
      data[one] = Math.min(255, (data[one] as number) + rest);
    data[at + 3] = 255;
  }
  return clear;
}

/** 5 by 7 dots, a row a number; only what a ref is written with. */
const GLYPHS: Record<string, number[]> = {
  e: [0, 0, 14, 17, 31, 16, 14],
  "0": [14, 17, 19, 21, 25, 17, 14],
  "1": [4, 12, 4, 4, 4, 4, 14],
  "2": [14, 17, 1, 2, 4, 8, 31],
  "3": [31, 2, 4, 2, 1, 17, 14],
  "4": [2, 6, 10, 18, 31, 2, 2],
  "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [6, 8, 16, 30, 17, 17, 14],
  "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14],
  "9": [14, 17, 17, 15, 1, 2, 12],
};
/** Pixels a dot takes: a label reads at the size an agent sees. */
const DOT = 2;
const PAD = 3;

const INK = [255, 255, 255] as const;
const MARK = [60, 20, 200] as const;

type Rect = { x: number; y: number; width: number; height: number };

function fill(
  { data, width, height }: Pixels,
  rect: Rect,
  [blue, green, red]: readonly [number, number, number],
): void {
  const right = Math.min(width, rect.x + rect.width);
  const bottom = Math.min(height, rect.y + rect.height);
  for (let y = Math.max(0, rect.y); y < bottom; y += 1)
    for (let x = Math.max(0, rect.x); x < right; x += 1) {
      const at = (y * width + x) * 4;
      data[at] = blue;
      data[at + 1] = green;
      data[at + 2] = red;
      data[at + 3] = 255;
    }
}

const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

/** Where the label of a control at `box` hides the least: never off the picture. */
function placeOf(
  box: Rect,
  size: { width: number; height: number },
  picture: Pixels,
  taken: Rect[],
): Rect {
  const at = (x: number, y: number): Rect => ({
    x: Math.max(0, Math.min(x, picture.width - size.width)),
    y: Math.max(0, Math.min(y, picture.height - size.height)),
    ...size,
  });
  const above = box.y - size.height;
  const places = [
    at(box.x, above),
    at(box.x + box.width - size.width, above),
    at(box.x, box.y + box.height),
    at(box.x + box.width, box.y),
    at(box.x - size.width, box.y),
    at(box.x, box.y),
  ];
  return (
    places.find((place) => !taken.some((other) => overlap(place, other))) ??
    (places[0] as Rect)
  );
}

/** Draw each of `boxes` on `picture`: a frame round it, and its ref. */
export function drawRefs(picture: Pixels, boxes: PageBox[]): void {
  const taken: Rect[] = [];
  const labels: { ref: string; place: Rect }[] = [];
  for (const { ref, ...share } of boxes) {
    const box: Rect = {
      x: Math.round(share.x * picture.width),
      y: Math.round(share.y * picture.height),
      width: Math.max(2, Math.round(share.width * picture.width)),
      height: Math.max(2, Math.round(share.height * picture.height)),
    };
    const { x, y, width, height } = box;
    fill(picture, { x, y, width, height: 1 }, MARK);
    fill(picture, { x, y: y + height - 1, width, height: 1 }, MARK);
    fill(picture, { x, y, width: 1, height }, MARK);
    fill(picture, { x: x + width - 1, y, width: 1, height }, MARK);
    const size = {
      width: (ref.length * 6 - 1) * DOT + PAD * 2,
      height: 7 * DOT + PAD * 2,
    };
    const place = placeOf(box, size, picture, taken);
    taken.push(place);
    labels.push({ ref, place });
  }
  // Over every frame: a label is what is read.
  for (const { ref, place } of labels) {
    fill(picture, place, INK);
    fill(
      picture,
      {
        x: place.x + 1,
        y: place.y + 1,
        width: place.width - 2,
        height: place.height - 2,
      },
      MARK,
    );
    [...ref].forEach((char, index) => {
      GLYPHS[char]?.forEach((row, line) => {
        for (let dot = 0; dot < 5; dot += 1)
          if (row & (16 >> dot))
            fill(
              picture,
              {
                x: place.x + PAD + (index * 6 + dot) * DOT,
                y: place.y + PAD + line * DOT,
                width: DOT,
                height: DOT,
              },
              INK,
            );
      });
    });
  }
}
