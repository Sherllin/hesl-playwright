import { expect, type Page } from '@playwright/test';
import { businessResponse, readApi, responseFor } from '../support/api';
import type { SavedPaper } from '../compose/matching.assertions';

interface ReviewTask {
  id: string;
  localDedupStatus?: string | null;
}

export class PaperReviewPage {
  constructor(private readonly page: Page) { }

  private context() {
    const url = new URL(this.page.url());
    const projectId = url.searchParams.get('projectId');
    const taskId = url.searchParams.get('taskId');
    expect(projectId).toMatch(/^\d+$/);
    expect(taskId).toMatch(/^\d+$/);
    return { projectId: projectId!, taskId: taskId! };
  }

  async readPaper(token: string, paperId: string): Promise<SavedPaper> {
    return readApi(this.page.request, token, `/qrepo/paper/project/${paperId}?${new URLSearchParams(this.context())}`);
  }

  async approveAndSubmit(token: string, paperId: string) {
    const approve = this.page.getByRole('button', { name: /^通\s*过$/ });
    await expect(approve).toHaveCount(1);
    await expect(approve).toBeEnabled({ timeout: 90_000 });
    const { projectId, taskId } = this.context();
    const query = new URLSearchParams({ projectId, resourceTaskId: taskId });
    const listReviews = () => readApi<ReviewTask[]>(this.page.request, token, `/qrepo/ai-review/papers/${paperId}/tasks?${query}`);
    const [{ aiReviewEnabled }, [initialReview]] = await Promise.all([
      readApi<{ aiReviewEnabled: boolean }>(this.page.request, token, '/system/capabilities'),
      listReviews(),
    ]);
    expect(typeof aiReviewEnabled).toBe('boolean');
    if ((aiReviewEnabled || initialReview) && initialReview?.localDedupStatus !== 'success') {
      let review: ReviewTask | undefined = initialReview;
      await expect.poll(async () => {
        review ??= (await listReviews())[0];
        if (!review) return undefined;
        const status = await readApi<ReviewTask>(this.page.request, token, `/qrepo/ai-review/tasks/${review.id}/status?${query}`);
        expect(status.localDedupStatus, '本轮审卷查重失败').not.toBe('failed');
        return status.localDedupStatus;
      }, { timeout: 120_000, intervals: [1_000, 3_000, 5_000], message: '本轮审卷查重完成后才能走归档' }).toBe('success');
    }
    await approve.click();
    const submit = this.page.getByRole('button', { name: /^提交任务$/ });
    await expect(submit).toBeEnabled();
    const approved = responseFor(this.page, 'POST', '/qrProject/paper-review/approve');
    await submit.click();
    await businessResponse(await approved);
  }
}
