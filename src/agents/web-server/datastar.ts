import type { IncomingMessage, ServerResponse } from 'node:http';
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/node';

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
 * Streams one `datastar-patch-elements` event per patch to the browser using the
 * official Datastar SDK (`@starfederation/datastar-sdk`), which sets the SSE
 * response headers and closes the stream when the callback returns.
 */
export async function streamElementPatches(
  req: IncomingMessage,
  res: ServerResponse,
  patches: ElementsPatch[]
): Promise<void> {
  await ServerSentEventGenerator.stream(req, res, (stream) => {
    for (const patch of patches) {
      stream.patchElements(patch.elements, { selector: patch.selector, mode: 'inner' });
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
