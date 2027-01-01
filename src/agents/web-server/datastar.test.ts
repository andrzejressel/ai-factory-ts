import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { patchFragment, readSignals, streamDatastar, streamElementPatches } from './datastar.ts';

/** Minimal fake of an incoming request: an event emitter with a method and url. */
function fakeRequest(method: string, url: string, body?: string): IncomingMessage {
  const request = new EventEmitter() as IncomingMessage;
  request.method = method;
  request.url = url;
  if (body !== undefined) {
    queueMicrotask(() => {
      request.emit('data', body);
      request.emit('end');
    });
  }
  return request;
}

/** Recorded output of a fake server response. */
interface FakeResponse {
  res: ServerResponse;
  body: string;
  headers: Record<string, unknown>;
  headersWrites: number;
  ended: boolean;
}

/** Minimal fake of a server response that records what was written to it. */
function fakeResponse(): FakeResponse {
  const emitter = new EventEmitter();
  const recorded: FakeResponse = {
    res: emitter as unknown as ServerResponse,
    body: '',
    headers: {},
    headersWrites: 0,
    ended: false,
  };

  Object.assign(emitter, {
    writeHead: (_status: number, headers: Record<string, unknown>) => {
      recorded.headers = headers;
      recorded.headersWrites += 1;
      return emitter;
    },
    flushHeaders: () => emitter,
    write: (chunk: string) => {
      recorded.body += chunk;
      return true;
    },
    end: () => {
      recorded.ended = true;
      return emitter;
    },
  });

  return recorded;
}

describe('streamDatastar', () => {
  it('opens a single SSE stream for the whole request and sends all patches on it', async () => {
    const res = fakeResponse();

    await streamDatastar(fakeRequest('POST', '/research'), res.res, (stream) => {
      patchFragment(stream, '#a', '<p>one</p>');
      patchFragment(stream, '#b', '<p>two</p>');
    });

    expect(res.headersWrites).toBe(1);
    expect(res.headers['Content-Type']).toBe('text/event-stream');
    expect(res.body).toBe(
      'event: datastar-patch-elements\n' +
        'data: selector #a\n' +
        'data: mode inner\n' +
        'data: elements <p>one</p>\n' +
        '\n' +
        'event: datastar-patch-elements\n' +
        'data: selector #b\n' +
        'data: mode inner\n' +
        'data: elements <p>two</p>\n' +
        '\n'
    );
    expect(res.ended).toBe(true);
  });

  it('supports async callbacks sending patches after awaiting work', async () => {
    const res = fakeResponse();

    await streamDatastar(fakeRequest('GET', '/'), res.res, async (stream) => {
      patchFragment(stream, '#a', '<p>one</p>');
      await Promise.resolve();
      patchFragment(stream, '#a', '<p>two</p>');
    });

    expect(res.headersWrites).toBe(1);
    expect(res.body.match(/event: datastar-patch-elements/g)).toHaveLength(2);
    expect(res.ended).toBe(true);
  });
});

describe('streamElementPatches', () => {
  it('streams one datastar-patch-elements event per patch', async () => {
    const res = fakeResponse();

    await streamElementPatches(fakeRequest('GET', '/'), res.res, [
      { selector: '#a', elements: '<p>one</p>' },
      { selector: '#b', elements: '<p>two</p>' },
    ]);

    expect(res.headersWrites).toBe(1);
    expect(res.headers['Content-Type']).toBe('text/event-stream');
    expect(res.body).toBe(
      'event: datastar-patch-elements\n' +
        'data: selector #a\n' +
        'data: mode inner\n' +
        'data: elements <p>one</p>\n' +
        '\n' +
        'event: datastar-patch-elements\n' +
        'data: selector #b\n' +
        'data: mode inner\n' +
        'data: elements <p>two</p>\n' +
        '\n'
    );
  });

  it('ends the response even when there are no patches', async () => {
    const res = fakeResponse();

    await streamElementPatches(fakeRequest('GET', '/'), res.res, []);

    expect(res.ended).toBe(true);
    expect(res.body).toBe('');
  });
});

describe('readSignals', () => {
  it('reads signals from the datastar query parameter of a GET request', async () => {
    const url = `/open-prs?datastar=${encodeURIComponent(JSON.stringify({ prReviewUrl: 'u' }))}`;

    expect(await readSignals(fakeRequest('GET', url))).toEqual({ prReviewUrl: 'u' });
  });

  it('reads signals from the JSON body of a POST request', async () => {
    const request = fakeRequest('POST', '/research', JSON.stringify({ prompt: 'do things' }));

    expect(await readSignals(request)).toEqual({ prompt: 'do things' });
  });

  it('returns an empty object when no signals were sent', async () => {
    expect(await readSignals(fakeRequest('GET', '/open-prs'))).toEqual({});
    expect(await readSignals(fakeRequest('POST', '/research', ''))).toEqual({});
  });

  it('returns an empty object when the signals are malformed', async () => {
    expect(await readSignals(fakeRequest('GET', '/open-prs?datastar=not-json'))).toEqual({});
    expect(await readSignals(fakeRequest('POST', '/research', 'not json'))).toEqual({});
  });
});
