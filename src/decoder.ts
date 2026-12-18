import { Transformer } from "@napi-rs/image";
import { with_native_id } from "./renderer.ts";
import type { NativeSink, ShadowNode, WindowNative } from "./types.ts";
import { readFileSync } from "node:fs";

export function decodeJXL(node: ShadowNode, property: string, value: unknown, native: NativeSink | null = null): boolean {
  if (node.name === 'img' && property === 'src' && typeof value === 'string' && value.endsWith("jxl")) {
    const transformer = new Transformer(readFileSync(value));
    const { width, height, colorType } = transformer.metadataSync();
    const raw = transformer.rawPixelsSync();

    const is16 = colorType >= 4;
    const samples = is16 ? new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2) : raw;
    const ch = samples.length / (width * height);
    const rgba = new Uint8Array(width * height * 4);
    const read = (idx: number) => (is16 ? samples[idx] >> 8 : samples[idx]);

    for (let i = 0, j = 0; i < samples.length; i += ch, j += 4) {
      rgba[j] = read(i);
      rgba[j + 1] = ch >= 3 ? read(i + 1) : rgba[j];
      rgba[j + 2] = ch >= 3 ? read(i + 2) : rgba[j];
      rgba[j + 3] = ch % 2 === 0 ? read(i + ch - 1) : 255;
    }

    with_native_id(node, id => (native as WindowNative | null)?.setImagePixels?.(id, width, height, rgba, 'rgba'));
    return true;
  }
  return false;
}
