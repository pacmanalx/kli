/**
 * The portrait /jobs shows beside what runs in the background: Steve Jobs, drawn in text from the photo "Steve Jobs
 * Headshot 2010" by Matt Yohe (https://commons.wikimedia.org/wiki/File:Steve_Jobs_Headshot_2010-CROP_(cropped_2).jpg),
 * licensed CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/). The drawing below is an adaptation of that
 * photo and is shared under the same license, CC BY-SA 3.0, not under Kli's MIT license.
 */

/** Each character a cell's brightness, 0 (dark) to 9 (light), so the screen picks the characters for its background. */
const LEVELS = [
  "0000000000012222210000000000",
  "0000000013555566666410000000",
  "0000001256666778789983000000",
  "0000011355577778888888400000",
  "0001221245556677788888740000",
  "0001222234567777789999761000",
  "0003211244444345543345764200",
  "0013201233211104831123667500",
  "0023122344566645877678777400",
  "0004321233333345698435678300",
  "0001321221122420134411366000",
  "0000001133332232125534550000",
  "0000000112234433345776730000",
  "0000000010124554345887400000",
  "0000000011001222213555000000",
  "0000000001100000001244000000",
  "0000000000111000023110000000",
];

export const PORTRAIT_WIDTH = LEVELS[0]!.length;

/** From few strokes to many: on a dark background a light part is drawn dense, on a light one the other way round. */
const RAMP = " .:-=+*#%@";

/** The portrait for a dark or a light background, its rows as wide as each other. */
export function portraitRows(dark: boolean): string[] {
  const ramp = dark ? RAMP : [...RAMP].reverse().join("");
  return LEVELS.map((row) => [...row].map((c) => ramp[Number(c)]).join(""));
}
