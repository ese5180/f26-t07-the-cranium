/**
 * The rollout tick's sweep of golden image promotions (console 2.31.5, issues #347 and #344): every
 * run (tick.mjs, once a minute) cancels, with force, each promotion job (gold-*, lib/golden.mjs) that
 * is still open while its release is revoked.
 *
 * Revoking a release cancels the promotions it can see (handlers/deployments.mjs cancelUnfinished),
 * and a promotion that is made while its release is revoked cancels its own job (handlers/golden.mjs).
 * Two gaps are left that no request can close:
 *
 *   - the promotion's request runs out of time around CreateJob while the release is revoked: from
 *     then on the request's adapter refuses every call (app.mjs guarded), so it can neither read the
 *     release again nor cancel its job, and AWS IoT makes the job anyway;
 *   - ListJobs does not show a job made a moment earlier when the revocation lists them (AWS does not
 *     promise that it does), and the promotion's own re-read saw the release still active.
 *
 * This is the backstop for both, outside any request. It is not instant: such a promotion is cancelled
 * by the next run, within about a minute. A board that took the job in that time may still seal the
 * release (up to firmware 1.19.4 it hands the record to its bootloader as it takes the job; from 1.19.5
 * it looks at the job once more first, issue #345). So after each cancel the job's executions are read,
 * and a promotion that a board took (lib/golden.mjs boardsThatTook) is not counted as cancelled: it is
 * `unconfirmed`, and logged at warn level with the boards (`golden_sweep_cancel_unconfirmed`): such a
 * board may seal it. So is one whose executions cannot be read after the cancel. A board that has sealed
 * it already is logged at error level (`golden_sweep_promotion_sealed`, below). The next run does not look
 * at it again: it is CANCELED by then, and whether a board sealed it is in that board's own report
 * (Device.golden).
 *
 * One run lists the jobs once. Only the gold-* jobs that are still open (IN_PROGRESS, SCHEDULED) are
 * looked at: the console cancels a promotion only with force, which ends its boards' executions too, so a
 * CANCELED one is over, as are COMPLETED and DELETION_IN_PROGRESS. With none open, nothing more is asked
 * of AWS. Otherwise each version's release is read once (getRelease reads consistently), and every open
 * promotion of a release that is revoked, or has no usable record at all, is cancelled. A release that
 * cannot be read, and a cancel that is refused or fails, are logged and tried again on the next run.
 *
 * Nothing goes in the activity log: the job itself keeps the reason code RELEASE_REVOKED and the comment.
 */

import { boardsThatTook, parseGoldenJobId } from '../lib/golden.mjs';
import { strictVersion } from '../lib/validate.mjs';
import { releaseFromItem, releaseKey } from './firmware.mjs';

// The statuses of a job that may still offer it to a board.
const OPEN = Object.freeze(['IN_PROGRESS', 'SCHEDULED']);
export const SWEEP_REASON = 'RELEASE_REVOKED';
export const SWEEP_COMMENT = 'revoked release, rollout tick';

function message(error) {
  return String(error?.message ?? error).slice(0, 200);
}

/**
 * @param {{ aws: object, log: (line: object) => void }} context  the tick's adapter (paced) and log
 * @returns {{ sweep: () => Promise<{ open: number, cancelled: string[], unconfirmed: string[], failed: string[] }> }}
 *   one run: how many promotions were open, those it cancelled, those it cancelled that a board had taken
 *   (or whose boards it could not read), and those it could not cancel
 */
export function createGoldenSweep({ aws, log }) {
  /**
   * The boards that had taken a promotion this run has just cancelled, or null when its executions cannot
   * be read. Boards, and an unreadable listing, are logged: the promotion is then not known to be stopped.
   *
   * A board that SUCCEEDED has sealed the release already. The sweep cannot tell whether that was before
   * or after the revocation, but it only sees promotions that the revocation missed, so most likely after:
   * a board seals about 10 s (firmware 1.19.4) or 20 s (1.19.5, after its last look) after it takes the job,
   * and the sweep comes up to a minute later. No cancel undoes that and the board is not at work on the job
   * any more, so the promotion still counts as cancelled, but such a board is named at error level
   * (`golden_sweep_promotion_sealed`): its golden image may be the revoked release. A board that only took
   * the promotion is named at warn level (`golden_sweep_cancel_unconfirmed`). From 1.19.5 it may still not
   * seal it; up to 1.19.4 it seals it anyway, and that warn line is the only one the tick writes about it,
   * since the job is CANCELED and no later run looks at it.
   */
  async function boardsOf(jobId) {
    let executions;
    try {
      executions = await aws.listJobExecutionsForJob(jobId);
    } catch (error) {
      log({ level: 'warn', event: 'golden_sweep_cancel_unconfirmed', promotion: jobId, error: message(error) });
      return null;
    }
    const taken = boardsThatTook(executions, { ownCancel: true });
    if (taken.length > 0) {
      log({ level: 'warn', event: 'golden_sweep_cancel_unconfirmed', promotion: jobId, taken });
    }
    const sealed = executions
      .filter((execution) => execution.status === 'SUCCEEDED')
      .map((execution) => execution.thing)
      .sort();
    if (sealed.length > 0) {
      log({
        level: 'error',
        event: 'golden_sweep_promotion_sealed',
        promotion: jobId,
        sealed,
        note: 'finished before this cancel, most likely after the revocation: its golden image may be the revoked release',
      });
    }
    return taken;
  }

  async function sweep() {
    const open = new Map(); // version -> ids of its open promotions
    let count = 0;
    for (const job of await aws.listJobs()) {
      const promotion = parseGoldenJobId(job.jobId);
      if (promotion === null || !OPEN.includes(job.status)) continue;
      if (!open.has(promotion.version)) open.set(promotion.version, []);
      open.get(promotion.version).push(job.jobId);
      count += 1;
    }
    const cancelled = [];
    const unconfirmed = [];
    const failed = [];
    if (count === 0) return { open: 0, cancelled, unconfirmed, failed };

    const versions = [];
    for (const version of [...open.keys()].sort()) {
      let release;
      try {
        release = releaseFromItem(await aws.getRelease(releaseKey(strictVersion(version).parts)));
      } catch (error) {
        // Not known to be revoked: left alone this run.
        log({ level: 'warn', event: 'golden_sweep_release_unread', version, error: message(error) });
        continue;
      }
      if (release !== null && release.status === 'active') continue;
      versions.push(version);
      for (const jobId of open.get(version).sort()) {
        try {
          const result = await aws.cancelJob({ jobId, force: true, reasonCode: SWEEP_REASON, comment: SWEEP_COMMENT });
          if (result.ok) {
            const taken = await boardsOf(jobId);
            if (taken !== null && taken.length === 0) cancelled.push(jobId);
            else unconfirmed.push(jobId);
          } else if (result.reason !== 'not_found') {
            // Refused: over by now, or not; the next run's listing says which.
            failed.push(jobId);
            log({ level: 'error', event: 'golden_sweep_cancel_failed', promotion: jobId, reason: result.reason });
          }
        } catch (error) {
          failed.push(jobId);
          log({ level: 'error', event: 'golden_sweep_cancel_failed', promotion: jobId, error: message(error) });
        }
      }
    }
    if (cancelled.length > 0) {
      log({
        event: 'golden_sweep_cancelled',
        versions: versions.filter((version) => open.get(version).some((jobId) => cancelled.includes(jobId))),
        promotions: cancelled,
      });
    }
    return { open: count, cancelled, unconfirmed, failed };
  }

  return { sweep };
}
