import type { IncomingMessage, ServerResponse } from 'node:http';
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/node';

/** A single Datastar SSE stream bound to one HTTP response. */
export type DatastarStream = ServerSentEventGenerator;

/**
 * A single `datastar-patch-elements` patch: replaces the contents of `selector`
 * with `elements`.
 */
export interface ElementsPatch {
  selector: string;
  /** HTML fragment to patch in. Must be a single line. */
  elements: string;
}

/**
 * Opens the single Datastar SSE stream for a request and runs `onStart` with the
 * generator. `ServerSentEventGenerator.stream` must only be called once per request,
 * so all events for the response must be sent through `stream` inside the callback.
 * The SDK sets the `text/event-stream` headers and closes the response when the
 * callback returns.
 */
export async function streamDatastar(
  req: IncomingMessage,
  res: ServerResponse,
  onStart: (stream: DatastarStream) => Promise<void> | void
): Promise<void> {
  await ServerSentEventGenerator.stream(req, res, onStart);
}

/**
 * Writes one `datastar-patch-elements` event that replaces the contents of
 * `selector` with `html` (which must be a single line) on an already-open stream.
 */
export function patchFragment(stream: DatastarStream, selector: string, html: string): void {
  stream.patchElements(html, { selector, mode: 'inner' });
}

/**
 * Streams one `datastar-patch-elements` event per patch to the browser using the
 * official Datastar SDK (`@starfederation/datastar-sdk`) in a single stream for the
 * whole request.
 */
export async function streamElementPatches(
  req: IncomingMessage,
  res: ServerResponse,
  patches: ElementsPatch[]
): Promise<void> {
  await streamDatastar(req, res, (stream) => {
    for (const patch of patches) {
      patchFragment(stream, patch.selector, patch.elements);
    }
  });
}

/**
 * Reads the Datastar signals sent with a request via the SDK: a JSON object in the
 * `datastar` query parameter for `GET`/`DELETE` requests, or the JSON request body
 * for other methods.
 *
 * Returns `{}` when the request carries no signals or they cannot be parsed. Because
 * the SDK reads the raw request stream, routes using this must not have the body
 * consumed by `express.json()` first.
 */
export async function readSignals(req: IncomingMessage): Promise<Record<string, unknown>> {
  const result = await ServerSentEventGenerator.readSignals(req);
  return result.success ? result.signals : {};
}
