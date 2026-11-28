/**
 * Simulated boards (docs/board-simulator.md, "Phase 3"; lib/simulated.mjs), made and removed from the Simulate
 * page, where their firmware runs.
 *
 *   POST   /api/sim/boards            201 { thing, board, expiresAt, endpoint, downloadPrefix }
 *   GET    /api/sim/boards            200 { boards: [{ thing, board, expiresAt, mine }] }
 *   DELETE /api/sim/boards/{thing}    200 { thing, deleted }
 *
 * Making one is a thing named cranium-sim-<8 random hex>, with the attributes of lib/simulated.mjs and no
 * certificate, outside the project's thing group: the devices list takes it in (handlers/devices.mjs). Its
 * tab connects with credentials for it alone, never a certificate. A person has at most SIMULATED_PER_PERSON
 * at once; making another first deletes their own that have expired. Release managers, on record as
 * sim.create and sim.delete; anyone signed in may list them. An expired board is deleted by whoever
 * makes one next, so that nothing is left behind for long; a list leaves them out.
 */

import { createHash, randomBytes } from 'node:crypto';

import { HttpError, notFound } from '../http.mjs';
import {
  SIMULATED_BOARD,
  SIMULATED_PER_PERSON,
  isExpired,
  isSimulatedThing,
  readSimulated,
  simulatedAttributes,
  simulatedThingName,
} from '../lib/simulated.mjs';
import { requireThing } from '../lib/validate.mjs';

/** A person as a simulated board's attribute names them: 16 hex digits of their sub's SHA-256. */
export function ownerOf(sub) {
  return createHash('sha256')
    .update(`cranium-sim ${String(sub)}`)
    .digest('hex')
    .slice(0, 16);
}

export function createSimulatedHandlers({ aws, config, now, devices, random = randomBytes }) {
  let endpoint = null;

  async function dataEndpoint() {
    if (endpoint === null) endpoint = await aws.describeDataEndpoint();
    return endpoint;
  }

  /** Every simulated board that has not expired; with `prune`, the expired ones are deleted on the way. */
  async function live({ prune = false } = {}) {
    const boards = [];
    let deleted = 0;
    for (const board of (await aws.listSimulatedThings()).map(readSimulated)) {
      if (board === null) continue;
      if (isExpired(board, now())) {
        if (prune) {
          await aws.deleteSimulatedThing(board.thing);
          deleted += 1;
        }
      } else {
        boards.push(board);
      }
    }
    if (deleted > 0) devices.forgetSimulated();
    return boards;
  }

  return {
    async create({ caller, entry }) {
      const owner = ownerOf(caller.sub);
      const mine = (await live({ prune: true })).filter((board) => board.owner === owner);
      if (mine.length >= SIMULATED_PER_PERSON) {
        throw new HttpError(
          409,
          'too_many_simulated',
          `You have ${mine.length} simulated boards, as many as one person may have. Delete one on the Simulate page.`
        );
      }
      const thing = simulatedThingName(random(4));
      entry.target = thing;
      const attributes = simulatedAttributes({ owner, nowMs: now() });
      const { created } = await aws.createThing({ thing, attributes });
      if (!created) throw new HttpError(409, 'simulated_exists', 'That simulated board exists already: try again.');
      devices.forgetSimulated();
      entry.detail.expiresAt = attributes.expires;
      return {
        status: 201,
        body: {
          thing,
          board: SIMULATED_BOARD,
          expiresAt: attributes.expires,
          endpoint: await dataEndpoint(),
          downloadPrefix: config.firmwareDownloadPrefix,
        },
      };
    },

    async list({ caller }) {
      const owner = ownerOf(caller.sub);
      const boards = (await live()).map((board) => ({
        thing: board.thing,
        board: board.board,
        expiresAt: board.expiresAt,
        mine: board.owner === owner,
      }));
      return { body: { boards } };
    },

    async remove({ params, entry }) {
      const thing = requireThing(params.thing);
      entry.target = thing;
      if (!isSimulatedThing(thing)) throw notFound('unknown_simulated', 'There is no simulated board of that name.');
      const { deleted } = await aws.deleteSimulatedThing(thing);
      devices.forgetSimulated();
      if (!deleted) throw notFound('unknown_simulated', 'There is no simulated board of that name.');
      return { body: { thing, deleted } };
    },
  };
}
