import { PullRequest, PRFile, ProviderService, DefaultBranchHead } from './ProviderService.ts';
import { capFilesToRead } from './ProjectFiles.ts';

/** Pages of the file listing to read at most (100 entries each), so a huge repository cannot run away. */
const MAX_SRC_PAGES = 30;

/** Pages of a pull request's changed files to read at most (100 each). */
const MAX_CHANGED_FILE_PAGES = 30;

/** Files to download at most in one scan (Bitbucket allows about 1,000 calls an hour), most security-relevant first. */
const MAX_FILES_TO_READ = 300;

/** A file path for a URL: each folder name encoded, the slashes kept. */
function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

export class BitbucketService implements ProviderService {
  private token: string;
  private baseUrl: string;

  constructor(token: string, baseUrl = 'https://api.bitbucket.org/2.0') {
    this.token = token;
    this.baseUrl = baseUrl;
  }

  private async fetchBitbucketApi(endpoint: string, options: RequestInit = {}) {
    const url = endpoint.startsWith('http') ? endpoint : `${this.baseUrl}${endpoint}`;
    const res = await fetch(url, {
      ...options,
      headers: {
        'Authorization': `Bearer ${this.token}`,
        'Accept': 'application/json',
        'User-Agent': 'CodeVibe-Edge-Function',
        ...options.headers,
      }
    });

    if (!res.ok) {
      console.error(`Bitbucket API error at ${endpoint}:`, res.statusText);
      throw new Error(`Bitbucket API failure: ${res.statusText}`);
    }

    return res;
  }

  /**
   * Maps raw Bitbucket API PR JSON to our PullRequest interface.
   */
  private mapPullRequest(pr: any): PullRequest {
    return {
      id: pr.id,
      number: pr.id, // Bitbucket uses numeric ID for PRs
      title: pr.title,
      state: pr.state === 'OPEN' ? 'open' : pr.state?.toLowerCase(),
      draft: Boolean(pr.draft),
      created_at: pr.created_on,
      updated_at: pr.updated_on,
      html_url: pr.links?.html?.href || '',
      user: {
        login: pr.author?.display_name || pr.author?.nickname || pr.author?.username || 'unknown',
        avatar_url: pr.author?.links?.avatar?.href || '',
      },
      head: {
        ref: pr.source?.branch?.name || '',
        sha: pr.source?.commit?.hash || '',
      },
      base: {
        ref: pr.destination?.branch?.name || '',
      },
    };
  }

  async getOpenPullRequests(owner: string, repo: string): Promise<PullRequest[]> {
    const res = await this.fetchBitbucketApi(`/repositories/${owner}/${repo}/pullrequests?state=OPEN&sort=-updated_on&pagelen=30`);
    const data = await res.json();
    return (data.values || []).map((pr: any) => this.mapPullRequest(pr));
  }

  async getPullRequestDetails(owner: string, repo: string, pullNumber: number): Promise<PullRequest> {
    const res = await this.fetchBitbucketApi(`/repositories/${owner}/${repo}/pullrequests/${pullNumber}`);
    const pr = await res.json();
    return this.mapPullRequest(pr);
  }

  async getChangedFiles(owner: string, repo: string, pullNumber: number): Promise<PRFile[]> {
    // Every page (following "next" only on this Bitbucket host): files past the first 100 used
    // to be left out without a word in the report.
    const stats: any[] = [];
    const origin = new URL(this.baseUrl).origin;
    let next: string | null = `/repositories/${owner}/${repo}/pullrequests/${pullNumber}/diffstat?pagelen=100`;
    for (let page = 0; next && page < MAX_CHANGED_FILE_PAGES; page++) {
      const res = await this.fetchBitbucketApi(next);
      const data = await res.json();
      if (!Array.isArray(data?.values)) throw new Error('Bitbucket returned no file list for this pull request.');
      stats.push(...data.values);
      next = typeof data.next === 'string' && data.next.startsWith(`${origin}/`) ? data.next : null;
    }

    return stats.map((stat: any) => {
      const filename = stat.new?.path || stat.old?.path || '';
      let status = 'modified';
      if (stat.status === 'added') status = 'added';
      else if (stat.status === 'removed') status = 'removed';
      else if (stat.status === 'renamed') status = 'renamed';

      const additions = stat.lines_added || 0;
      const deletions = stat.lines_removed || 0;

      return {
        filename,
        status,
        additions,
        deletions,
        changes: additions + deletions,
      };
    });
  }

  async getDiff(owner: string, repo: string, pullNumber: number): Promise<string> {
    const res = await this.fetchBitbucketApi(`/repositories/${owner}/${repo}/pullrequests/${pullNumber}/diff`, {
      headers: { 'Accept': 'text/plain' }
    });
    return await res.text();
  }

  async getDefaultBranchHead(owner: string, repo: string): Promise<DefaultBranchHead> {
    const repoRes = await this.fetchBitbucketApi(`/repositories/${owner}/${repo}`);
    const data = await repoRes.json();
    const branch: string = data?.mainbranch?.name;
    if (!branch) throw new Error('This repository has no commits yet.');
    const branchRes = await this.fetchBitbucketApi(`/repositories/${owner}/${repo}/refs/branches/${encodeURIComponent(branch)}`);
    const branchData = await branchRes.json();
    const sha: string = branchData?.target?.hash;
    if (!sha) throw new Error('This repository has no commits yet.');
    const href = data?.links?.html?.href;
    const url = typeof href === 'string' && href.startsWith('https://') ? href : null;
    return { branch, sha, url };
  }

  async getFileContent(owner: string, repo: string, path: string, ref: string): Promise<string> {
    const res = await this.fetchBitbucketApi(`/repositories/${owner}/${repo}/src/${encodeURIComponent(ref)}/${encodePath(path)}`, {
      headers: { 'Accept': 'text/plain' }
    });
    return await res.text();
  }

  async getRepositoryFiles(
    owner: string,
    repo: string,
    commitSha: string,
    isSupportedFile: (path: string) => boolean
  ): Promise<{ path: string; content: string }[]> {
    // A failed listing is an error, not an empty project: an empty list would report "Nothing to check".
    // A single file that fails to download is skipped below.
    // The listing is paged: follow "next" (only on this Bitbucket host) up to MAX_SRC_PAGES.
    const supported: string[] = [];
    const origin = new URL(this.baseUrl).origin;
    let next: string | null = `/repositories/${owner}/${repo}/src/${encodeURIComponent(commitSha)}/?pagelen=100&max_depth=10`;
    for (let page = 0; next && page < MAX_SRC_PAGES; page++) {
      const res = await this.fetchBitbucketApi(next);
      const data = await res.json();
      if (!Array.isArray(data?.values)) throw new Error('Bitbucket returned no file list for this commit.');
      for (const item of data.values) {
        if (item?.type === 'commit_file' && typeof item.path === 'string' && isSupportedFile(item.path)) {
          supported.push(item.path);
        }
      }
      next = typeof data?.next === 'string' && data.next.startsWith(`${origin}/`) ? data.next : null;
    }
    const files = capFilesToRead(supported, MAX_FILES_TO_READ).map((path) => ({ path }));
    if (files.length < supported.length) {
      console.warn(`[BitbucketService] Reading ${files.length} of ${supported.length} files (most security-relevant first).`);
    }

    const results: { path: string; content: string }[] = [];

    for (let i = 0; i < files.length; i += 10) {
      const chunk = files.slice(i, i + 10);
      const chunkResults = await Promise.all(
        chunk.map(async (file: any) => {
          try {
            const content = await this.getFileContent(owner, repo, file.path, commitSha);
            return { path: file.path, content };
          } catch {
            return null;
          }
        })
      );

      for (const r of chunkResults) {
        if (r) results.push(r);
      }
    }

    return results;
  }
}
