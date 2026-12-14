import { ImageResponse } from "next/og";
import { GHOST_OG_ALT, GHOST_OG_SIZE, renderGhostOgCard } from "@/lib/ghost-og-card";

export const alt = GHOST_OG_ALT;
export const size = {
  width: 1200,
  height: 630,
};
export const contentType = "image/png";

export default function OpenGraphImage(): ImageResponse {
  return new ImageResponse(renderGhostOgCard(), {
    width: GHOST_OG_SIZE.width,
    height: GHOST_OG_SIZE.height,
  });
}
