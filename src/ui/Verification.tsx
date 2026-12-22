import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import {
  CryptoEvent,
  VerificationPhase,
  VerificationRequestEvent,
  VerifierEvent,
  type ShowSasCallbacks,
  type VerificationRequest,
} from "matrix-js-sdk/lib/crypto-api";
import { isThisDeviceVerified, restoreKeys, unlockWithRecoveryKey, type RestoreStatus } from "../matrix";

export function Verification({ client }: { client: MatrixClient }) {
  const [verified, setVerified] = useState<boolean | null>(null);
  const [request, setRequest] = useState<VerificationRequest | null>(null);
  const [keyForm, setKeyForm] = useState(false);
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState<RestoreStatus | null>(null);

  const check = useCallback(() => {
    isThisDeviceVerified(client).then((value) => {
      setVerified(value);
      if (value) {
        setKey("");
        setKeyForm(false);
      }
    }, console.warn);
  }, [client]);

  useEffect(() => {
    check();
    // Only requests from your own account are handled here.
    const incoming = (r: VerificationRequest) => {
      if (r.isSelfVerification) setRequest((current) => current ?? r);
    };
    client.on(CryptoEvent.VerificationRequestReceived, incoming);
    client.on(CryptoEvent.UserTrustStatusChanged, check);
    client.on(CryptoEvent.KeysChanged, check);
    client.on(CryptoEvent.DevicesUpdated, check);
    return () => {
      client.off(CryptoEvent.VerificationRequestReceived, incoming);
      client.off(CryptoEvent.UserTrustStatusChanged, check);
      client.off(CryptoEvent.KeysChanged, check);
      client.off(CryptoEvent.DevicesUpdated, check);
    };
  }, [client, check]);

  const unlock = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await unlockWithRecoveryKey(client, key, setRestore);
      setKey("");
      setKeyForm(false);
      check();
    } catch (err: any) {
      setError(err?.data?.error ?? err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {verified === false && !request && (
        <div className="banner">
          <span>Verify this session to read encrypted history and be trusted by your contacts.</span>
          <button
            onClick={() =>
              client
                .getCrypto()!
                .requestOwnUserVerification()
                .then(setRequest, (e) => setError(e.message))
            }
          >
            Verify with another session
          </button>
          <button onClick={() => setKeyForm(true)}>Use recovery key</button>
          {error && !keyForm && <span className="error">{error}</span>}
        </div>
      )}
      {restore && (
        <div className={`banner ${restore.kind === "failed" ? "warn" : ""}`} role="status">
          <span>{restore.text}</span>
          {restore.kind === "failed" && <button onClick={() => void restoreKeys(client, setRestore)}>Try again</button>}
          {restore.kind !== "working" && <button onClick={() => setRestore(null)}>Dismiss</button>}
        </div>
      )}
      {keyForm && verified === false && (
        <div className="modal">
          <form onSubmit={unlock}>
            <h3>Recovery key or passphrase</h3>
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoFocus autoComplete="off" />
            <p className="error">{error}</p>
            <button disabled={busy || !key}>{busy ? "Checking…" : "Verify"}</button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setKey("");
                setError("");
                setKeyForm(false);
              }}
            >
              Cancel
            </button>
          </form>
        </div>
      )}
      {request && (
        <SasDialog
          request={request}
          onClose={() => {
            setRequest(null);
            check();
          }}
        />
      )}
    </>
  );
}

function SasDialog({ request, onClose }: { request: VerificationRequest; onClose: () => void }) {
  const [phase, setPhase] = useState(request.phase);
  const [sas, setSas] = useState<ShowSasCallbacks | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    let attached = false;
    let starting = false;
    let active: typeof request.verifier;
    const update = () => {
      setPhase(request.phase);
      if (request.phase === VerificationPhase.Ready && request.initiatedByMe && !request.verifier && !starting) {
        starting = true;
        void request.startVerification("m.sas.v1").then(update, console.warn);
      }
      const verifier = request.verifier;
      if (verifier && !attached) {
        attached = true;
        active = verifier;
        verifier.on(VerifierEvent.ShowSas, setSas);
        const existing = verifier.getShowSasCallbacks();
        if (existing) setSas(existing);
        void verifier.verify().catch(console.warn);
      }
    };
    request.on(VerificationRequestEvent.Change, update);
    update();
    return () => {
      active?.off(VerifierEvent.ShowSas, setSas);
      request.off(VerificationRequestEvent.Change, update);
    };
  }, [request]);

  const over = phase === VerificationPhase.Done || phase === VerificationPhase.Cancelled;

  return (
    <div className="modal">
      <div>
        <h3>Verify session</h3>
        {phase === VerificationPhase.Done ? (
          <p>✅ Verified.</p>
        ) : phase === VerificationPhase.Cancelled ? (
          <p>Verification was cancelled.</p>
        ) : sas?.sas.emoji ? (
          <>
            <p>Do both screens show the same emoji, in the same order?</p>
            <div className="emoji">
              {sas.sas.emoji.map(([emoji, name], i) => (
                <span key={i}>
                  <b>{emoji}</b>
                  {name}
                </span>
              ))}
            </div>
            <button
              disabled={confirmed}
              onClick={() => {
                setConfirmed(true);
                void sas.confirm().catch(console.warn);
              }}
            >
              {confirmed ? "Waiting for the other session…" : "They match"}
            </button>
            <button onClick={() => sas.mismatch()}>They don’t match</button>
          </>
        ) : !request.initiatedByMe && phase === VerificationPhase.Requested ? (
          <>
            <p>Another of your sessions asks to verify. Accept only if you started this.</p>
            <button onClick={() => void request.accept().catch(console.warn)}>Accept</button>
          </>
        ) : (
          <p>Open Element on another device and accept the request there.</p>
        )}
        <button
          onClick={() => {
            if (!over) void request.cancel().catch(console.warn);
            onClose();
          }}
        >
          {over ? "Close" : "Cancel"}
        </button>
      </div>
    </div>
  );
}
