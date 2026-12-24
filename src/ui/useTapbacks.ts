import { useEffect, useState, useSyncExternalStore } from "react";
import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { CryptoEvent } from "matrix-js-sdk/lib/crypto-api";
import { isMine, myIds } from "../own";
import { knownRevision, onKnownChange, type NewDevice } from "../senders";
import { bridgeSupport } from "../bridges";
import { foldTapbacks, tapbackOf, type Folded } from "../tapbacks";
import { shieldWarning, trustOf, type Trust } from "./Message";

/** What the crypto says of each encrypted one of these messages, by ID. */
function useTrust(client: MatrixClient, events: MatrixEvent[]): Map<string, Trust> {
  const [trust, setTrust] = useState(new Map<string, Trust>());
  const ids = events.map((e) => e.getId()).join(" ");
  useEffect(() => {
    if (!ids) return;
    let revision = 0;
    const check = async () => {
      const current = ++revision;
      const found = await Promise.all(
        events
          .filter((e) => e.isEncrypted())
          .map(async (e) => [e.getId()!, await trustOf(client, e.replacingEvent() ?? e)] as const),
      );
      if (current === revision) setTrust(new Map(found));
    };
    void check();
    client.on(CryptoEvent.UserTrustStatusChanged, check);
    client.on(CryptoEvent.DevicesUpdated, check);
    return () => {
      revision++;
      client.off(CryptoEvent.UserTrustStatusChanged, check);
      client.off(CryptoEvent.DevicesUpdated, check);
    };
  }, [client, ids]);
  return trust;
}

/**
 * These messages with the reactions that arrived as texts folded into what they react to. A text stays
 * a message if you wrote it, if it would carry a warning, which folding would hide, or if `keep` says so.
 */
export function useTapbacks(
  client: MatrixClient,
  room: Room,
  events: MatrixEvent[],
  covered: NewDevice[] | undefined,
  keep: (event: MatrixEvent) => boolean,
): Folded {
  useSyncExternalStore(onKnownChange, knownRevision);
  const mine = myIds(client);
  const texts = bridgeSupport(room).reactionTexts
    ? events.filter((e) => tapbackOf(e) && !isMine(room, e, mine) && !keep(e))
    : [];
  const trust = useTrust(client, texts);
  const may = new Set(texts.filter((e) => !shieldWarning(client, e, trust.get(e.getId()!), covered)));
  return foldTapbacks(events, (e) => may.has(e));
}
