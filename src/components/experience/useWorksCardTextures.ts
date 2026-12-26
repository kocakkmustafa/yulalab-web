"use client";

import { invalidate } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { CanvasTexture, DataTexture, LinearFilter, SRGBColorSpace, type Texture } from "three";

import { presentationImageUrl } from "./useShowcaseTextures";
import type { ExperienceProduct } from "./types";

/** W7 Z09: the picture a works card shows (first screenshot, else the app icon) paints the ground behind it. */
export function worksCardPath(product: ExperienceProduct): string | undefined {
  return product.screenshots[0]?.path ?? product.icon;
}

// W7 Z09 t2: the ground only shows a very blurred colour patch, never the picture itself: the card picture is cut to a square and
// stepped down to a 24 px canvas (half resolution each step, like the reference's half-resolution gaussian); the bilinear lookup
// and the shader taps blur it further.
const SIZE = 24;

function cardTexture(image: HTMLImageElement): Texture | null {
  if (image.width <= 0 || image.height <= 0) return null;
  const side = Math.min(image.width, image.height);
  let source: CanvasImageSource = image;
  let sx = (image.width - side) / 2;
  let sy = (image.height - side) / 2;
  let sSize = side;
  for (const size of [128, 64, 32, SIZE]) {
    const step = document.createElement("canvas");
    step.width = size;
    step.height = size;
    const stepContext = step.getContext("2d");
    if (!stepContext) return null;
    stepContext.imageSmoothingQuality = "high";
    stepContext.drawImage(source, sx, sy, sSize, sSize, 0, 0, size, size);
    source = step;
    sx = 0;
    sy = 0;
    sSize = size;
  }
  const canvas = source as HTMLCanvasElement;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  return texture;
}

/**
 * YL-085 (questions 57 and 58): a picture that does not load, or not yet, leaves a plain dark ground, as dark as the
 * edges behind a real picture. Without it the room stayed as it was, and in the light theme white text stood on a near-white room.
 */
function darkGround(): Texture {
  const texture = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  texture.needsUpdate = true;
  return texture;
}

/**
 * One texture per product: the plain dark ground from the start, the small picture as soon as it is in (YL-085, question 58);
 * empty until enabled. The list keeps its identity and is filled in place: a picture that comes asks for one more frame of
 * the scene, not for a new render. GridRoom fades it in.
 */
export function useWorksCardTextures(products: readonly ExperienceProduct[], enabled: boolean): readonly Texture[] {
  const [requested, setRequested] = useState(false);
  // The product list may be a new array on every render; only a change of the card pictures reloads.
  const key = products.map((product) => worksCardPath(product) ?? "").join("|");
  const productsRef = useRef(products);
  productsRef.current = products;
  useEffect(() => { if (enabled) setRequested(true); }, [enabled]);
  const [textures] = useState<Texture[]>(() => []);
  // One dark ground for all products of this scene, so it is sent to the card once; it is freed with the scene.
  const darkRef = useRef<Texture | null>(null);
  useEffect(() => () => {
    textures.forEach((texture) => { if (texture !== darkRef.current) texture.dispose(); });
    darkRef.current?.dispose();
    darkRef.current = null;
    textures.length = 0;
  }, [textures]);
  useEffect(() => {
    if (!requested) return;
    let active = true;
    const dark = darkRef.current ??= darkGround();
    const put = (index: number, texture: Texture) => {
      const previous = textures[index];
      textures[index] = texture;
      if (previous && previous !== dark && previous !== texture) previous.dispose();
      invalidate();
    };
    const list = productsRef.current;
    textures.splice(list.length).forEach((texture) => { if (texture !== dark) texture.dispose(); });
    list.forEach((product, index) => {
      // After a change of the pictures the old one stays until the new one is decided.
      if (!textures[index]) put(index, dark);
      const path = worksCardPath(product);
      if (!path) { put(index, dark); return; }
      const image = new window.Image();
      image.onload = () => { if (active) put(index, cardTexture(image) ?? dark); };
      image.onerror = () => { if (active) put(index, dark); };
      image.src = presentationImageUrl(path);
    });
    return () => { active = false; };
  }, [requested, key, textures]);
  return textures;
}
