import { ensureManagedModelsForTeam } from '../free-plan/ensure-managed-models';
import type { OnboardingRepository } from './onboarding.repository';
import type { OnboardingStatus } from './onboarding.types';

/** Builds the team's getting-started status from its real data. */
export class OnboardingService {
  constructor(private readonly repo: OnboardingRepository) {}

  /**
   * Reads all four steps in parallel.
   *
   * Each step is judged on its own fact, never on the steps before it, so a team that
   * only reports traces through an SDK still sees "first request" done.
   *
   * First gives the team the free plan's managed models when the server provides them, so a
   * team created before the free plan (or before the key was set) gets them on its next visit.
   *
   * @param teamId - The caller's active team.
   * @returns The status of each step for the whole team.
   * @throws If seeding the managed models fails (a database error).
   */
  async getStatus(teamId: string): Promise<OnboardingStatus> {
    await ensureManagedModelsForTeam(teamId);
    const [credential, model, apiKey, firstRequest] = await Promise.all([
      this.repo.hasCredential(teamId),
      this.repo.hasModel(teamId),
      this.repo.hasApiKey(teamId),
      this.repo.hasRequest(teamId),
    ]);
    return { credential, model, apiKey, firstRequest };
  }
}
