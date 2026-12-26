"use client";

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
 * YL-085 (question 57, founder's yes of 2026-12-26): a picture that does not load leaves a plain dark ground, as dark as the
 * edges behind a real picture. Without it the room stayed as it was, and in the light theme white text stood on a near-white room.
 */
function darkGround(): Texture {
  const texture = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  texture.needsUpdate = true;
  return texture;
}

/** One small texture per product, the plain dark ground where the picture fails; empty while loading. Loads only once enabled. */
export function useWorksCardTextures(products: readonly ExperienceProduct[], enabled: boolean): readonly Texture[] {
  const [requested, setRequested] = useState(false);
  const [loaded, setLoaded] = useState<readonly Texture[]>([]);
  // The product list may be a new array on every render; only a change of the card pictures reloads.
  const key = products.map((product) => worksCardPath(product) ?? "").join("|");
  const productsRef = useRef(products);
  productsRef.current = products;
  useEffect(() => { if (enabled) setRequested(true); }, [enabled]);
  // The set currently handed out. A new set replaces it first and only then is the old one disposed, so `loaded` never
  // holds disposed textures while the next set is still loading; unmount disposes what is left.
  const currentRef = useRef<Texture[]>([]);
  useEffect(() => () => { currentRef.current.forEach((texture) => texture.dispose()); currentRef.current = []; }, []);
  useEffect(() => {
    if (!requested) return;
    let active = true;
    const requests = productsRef.current.map((product) => new Promise<HTMLImageElement | null>((resolve) => {
      const path = worksCardPath(product);
      if (!path) { resolve(null); return; }
      const image = new window.Image();
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = presentationImageUrl(path);
    }));
    void Promise.all(requests).then((images) => {
      if (!active) return;
      const next = images.map((image) => (image && cardTexture(image)) ?? darkGround());
      const previous = currentRef.current;
      currentRef.current = next;
      setLoaded(next);
      previous.forEach((texture) => texture.dispose());
    });
    return () => { active = false; };
  }, [requested, key]);
  return loaded;
}
