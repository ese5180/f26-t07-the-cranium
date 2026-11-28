/**
 * Lambda entry point of the Memfault forwarder (handler: memfault.handler), the function MemfaultFn.
 *
 * One AWS IoT rule invokes it, one message at a time (MemfaultRule, infra/template.yaml): a frame that a
 * board on firmware 1.14.0 or later published on cranium/<thing>/memfault, with one Memfault chunk in it.
 * It reads the project key from AWS Secrets Manager, posts the chunk to Memfault, and answers the board
 * on its commands topic (forwarder.mjs says when, and when not).
 */

import { createMemfaultStore } from './aws-memfault.mjs';
import { createOwnCopyStore } from './aws-own-memfault.mjs';
import { createForwarder } from './forwarder.mjs';
import { createOwnCopy } from './lib/own-memfault.mjs';

const log = (line) => console.log(JSON.stringify(line));
const ownStore = createOwnCopyStore(process.env);

export const handler = createForwarder({
  store: createMemfaultStore(process.env),
  log,
  // Our own copy of what Memfault is given (stage 3 of our own Memfault), when the stack gives this function
  // the events table and the firmware bucket.
  keepCopy: ownStore === null ? null : createOwnCopy({ store: ownStore, log }),
});
