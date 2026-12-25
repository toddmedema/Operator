// What a chat's bridge tells of it: what its network can do with what's sent to it, so that nothing is offered
// that would be no use there, what became of what was sent, and which Discord server it's part of.
import type { Room } from "matrix-js-sdk";
import { botsIn } from "./contacts";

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

/**
 * The Discord server a chat is a channel of, and its icon's address if it has one, as the bridge describes
 * them. Null for a direct or group message, which is in no server.
 */
export function discordServer(room: Room): { name: string; icon?: string } | null {
  const state = room.getLiveTimeline?.().getState?.("f" as any);
  for (const event of ["m.bridge", "uk.half-shot.bridge"].flatMap((type) => state?.getStateEvents(type) ?? [])) {
    const { protocol, network } = event.getContent();
    // mautrix-discord calls itself discordgo, and the older bridge discord.
    if (protocol?.id !== "discordgo" && protocol?.id !== "discord") continue;
    const { displayname: name, avatar_url: icon } = network ?? {};
    if (typeof name === "string" && name) return { name, icon: typeof icon === "string" && icon ? icon : undefined };
  }
  return null;
}

/**
 * What a chat's bridge says of a message it couldn't pass on, and why if it says, or null. Only the
 * bridge's own bot is believed, and only its latest word, since it can go on to succeed.
 */
export function bridgeFailure(room: Room, eventId: string): { unsure: boolean; why: string } | null {
  const reports = room.relations.getChildEventsForEvent(eventId, "m.reference", "com.beeper.message_send_status");
  if (!reports) return null;
  const bots = botsIn(room);
  const [latest] = reports
    .getRelations()
    .filter((e) => bots.has(e.getSender()!) && !e.isRedacted())
    .sort((a, b) => b.getTs() - a.getTs());
  const { status, reason, message } = latest?.getContent() ?? {};
  // Bridges call most refusals "retriable", ones that will never work included.
  if (status !== "FAIL_RETRIABLE" && status !== "FAIL_PERMANENT") return null;
  return {
    // The reason given when it stopped waiting for the network, which may yet have got the message.
    unsure: reason === "m.event_too_old",
    why: typeof message === "string" ? message.slice(0, 200) : "",
  };
}
