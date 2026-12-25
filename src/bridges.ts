// What a bridged network can do with what's sent to it, so that nothing is offered that would be no use there.
import type { Room } from "matrix-js-sdk";

export interface BridgeSupport {
  /** Whether an emoji reaction to a message reaches the network. */
  reactions: boolean;
  /** Whether reactions from the network arrive as texts that quote what they react to. */
  reactionTexts: boolean;
  /** Set if the only files that get through are pictures of these types, up to this size. */
  pictures?: PictureLimit;
}

export interface PictureLimit {
  network: string;
  types: string[];
  maxBytes: number;
}

/** A plain Matrix room, and any bridge not listed below. */
const EVERYTHING: BridgeSupport = { reactions: true, reactionTexts: false };

/** What each bridge lacks, by the protocol ID it declares in its rooms. */
const BRIDGES: Record<string, Partial<BridgeSupport>> = {
  // Google Voice. Its bridge turns away anything else and resizes nothing.
  gvoice: {
    reactions: false,
    reactionTexts: true,
    pictures: {
      network: "Google Voice",
      types: ["image/jpeg", "image/png", "image/gif", "image/bmp", "image/tiff"],
      maxBytes: 2_000_000, // The bridge allows 2 MiB and Google says 2 MB.
    },
  },
};

export function bridgeSupport(room: Room): BridgeSupport {
  const state = room.getLiveTimeline?.().getState?.("f" as any);
  return ["m.bridge", "uk.half-shot.bridge"]
    .flatMap((type) => state?.getStateEvents(type) ?? [])
    .reduce((support, event) => ({ ...support, ...BRIDGES[event.getContent().protocol?.id] }), EVERYTHING);
}
