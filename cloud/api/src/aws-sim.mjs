/**
 * The AWS calls of simulated boards (lib/simulated.mjs, handlers/sim.mjs, docs/board-simulator.md): one more
 * module that imports the AWS SDK, beside aws.mjs, held to the same rules as aws-provision.mjs. Handlers
 * never see an SDK client, command or exception; a failure is thrown as an Error with name "AwsError", code
 * "throttled" | "failed", operation, awsError and awsStatus. test/fake-aws.mjs implements the same methods in
 * memory (keep the two in step).
 *
 *   listSimulatedThings()          -> [{ thing, attributes }]   the things marked simulated=true, at most 500
 *   deleteSimulatedThing(thing)    -> { deleted: boolean }      false: it was not there; only cranium-sim-*
 *
 * Creating one is aws-provision.mjs's createThing, with its attributes and no group.
 */

import { DeleteThingCommand, IoTClient, ListThingsCommand } from '@aws-sdk/client-iot';

import { isSimulatedThing } from './lib/simulated.mjs';

const CONNECT_TIMEOUT_MS = 1000;
const IDLE_TIMEOUT_MS = 3000;
const CALL_TIMEOUT_MS = 4000;
const MAX_ATTEMPTS = 2;
const PAGES_MAX = 2;
const THROTTLING = new Set(['ThrottlingException', 'Throttling', 'TooManyRequestsException', 'RequestLimitExceeded']);

function nameOf(cause) {
  return cause !== null && typeof cause === 'object' && typeof cause.name === 'string' ? cause.name : 'Error';
}

function statusOf(cause) {
  const status = cause?.$metadata?.httpStatusCode;
  return Number.isInteger(status) ? status : null;
}

function failure(operation, cause) {
  const error = new Error(`${operation}: ${nameOf(cause)}: ${String(cause?.message ?? cause).slice(0, 300)}`);
  error.name = 'AwsError';
  error.code =
    THROTTLING.has(nameOf(cause)) || statusOf(cause) === 429 || cause?.$retryable?.throttling === true
      ? 'throttled'
      : 'failed';
  error.operation = operation;
  error.awsError = nameOf(cause);
  error.awsStatus = statusOf(cause);
  return error;
}

/** @param {Record<string, string|undefined>} env  the Lambda environment */
export function createSimulatedAws(env) {
  const region = env?.AWS_REGION;
  if (typeof region !== 'string' || region === '') throw new Error('Environment variable AWS_REGION is missing');
  const iot = new IoTClient({
    region,
    maxAttempts: MAX_ATTEMPTS,
    requestHandler: {
      connectionTimeout: CONNECT_TIMEOUT_MS,
      socketTimeout: IDLE_TIMEOUT_MS,
      requestTimeout: CALL_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    },
  });

  async function send(operation, command, allow = []) {
    try {
      return await iot.send(command);
    } catch (cause) {
      if (allow.includes(nameOf(cause))) return null;
      throw failure(operation, cause);
    }
  }

  return Object.freeze({
    async listSimulatedThings() {
      const found = [];
      let nextToken;
      for (let page = 0; page < PAGES_MAX; page += 1) {
        const out = await send(
          'ListThings',
          new ListThingsCommand({ attributeName: 'simulated', attributeValue: 'true', maxResults: 250, nextToken })
        );
        for (const item of out?.things ?? []) {
          if (isSimulatedThing(item?.thingName)) {
            found.push({ thing: item.thingName, attributes: { ...(item.attributes ?? {}) } });
          }
        }
        nextToken = out?.nextToken;
        if (!nextToken) break;
      }
      return found;
    },

    async deleteSimulatedThing(thing) {
      if (!isSimulatedThing(thing)) throw new TypeError('only a simulated board is deleted here');
      const out = await send('DeleteThing', new DeleteThingCommand({ thingName: thing }), [
        'ResourceNotFoundException',
      ]);
      return { deleted: out !== null };
    },
  });
}
