import { PullRequest, PRFile, ProviderService, DefaultBranchHead } from './ProviderService.ts';

/** Pages of a pull request's changed files to read at most (100 each); GitHub lists up to 3,000. */
const MAX_CHANGED_FILE_PAGES = 30;

export class GithubService implements ProviderService {
  private token: string;

  constructor(token: string) {
    this.token = token;
  }

  private async fetchGithubApi(endpoint: string, options: RequestInit = {}) {
    const res = await fetch(`https://api.github.com${endpoint}`, {
      ...options,
      headers: {
        'Authorization': `Bearer ${this.token}`,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'CodeVibe-Edge-Function',
        ...options.headers,
      }
    });

    if (!res.ok) {
      console.error(`GitHub API error at ${endpoint}:`, res.statusText);
      throw new Error(`GitHub API failure: ${res.statusText}`);
    }

    return res;
  }

  /**
   * Maps raw GitHub API PR JSON to our PullRequest interface.
   * Single source of truth — used by both list and detail endpoints.
   */
  private mapPullRequest(pr: any): PullRequest {
    return {
      id: pr.id,
      number: pr.number,
      title: pr.title,
      state: pr.state,
      draft: pr.draft,
      created_at: pr.created_at,
      updated_at: pr.updated_at,
      html_url: pr.html_url,
      user: {
        login: pr.user.login,
        avatar_url: pr.user.avatar_url,
      },
      head: { ref: pr.head.ref, sha: pr.head.sha },
      base: { ref: pr.base.ref },
    };
  }

  async getOpenPullRequests(owner: string, repo: string): Promise<PullRequest[]> {
    const res = await this.fetchGithubApi(`/repos/${owner}/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=30`);
    const data = await res.json();
    return data.map((pr: any) => this.mapPullRequest(pr));
  }

  async getPullRequestDetails(owner: string, repo: string, pullNumber: number): Promise<PullRequest> {
    const res = await this.fetchGithubApi(`/repos/${owner}/${repo}/pulls/${pullNumber}`);
    const pr = await res.json();
    return this.mapPullRequest(pr);
  }

  async getChangedFiles(owner: string, repo: string, pullNumber: number): Promise<PRFile[]> {
    // Every page: files past the first 100 used to be left out without a word in the report.
    const files: any[] = [];
    for (let page = 1; page <= MAX_CHANGED_FILE_PAGES; page++) {
      const res = await this.fetchGithubApi(`/repos/${owner}/${repo}/pulls/${pullNumber}/files?per_page=100&page=${page}`);
      const batch = await res.json();
      if (!Array.isArray(batch)) throw new Error('GitHub returned no file list for this pull request.');
      files.push(...batch);
      if (batch.length < 100) break;
    }
    return files.map((file: any) => ({
      filename: file.filename,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      changes: file.changes,
    }));
  }

  async getDiff(owner: string, repo: string, pullNumber: number): Promise<string> {
    const res = await this.fetchGithubApi(`/repos/${owner}/${repo}/pulls/${pullNumber}`, {
      headers: {
        'Accept': 'application/vnd.github.v3.diff'
      }
    });
    return await res.text();
  }

  async getDefaultBranchHead(owner: string, repo: string): Promise<DefaultBranchHead> {
    const repoRes = await this.fetchGithubApi(`/repos/${owner}/${repo}`);
    const repoData = await repoRes.json();
    const branch: string = repoData.default_branch;
    if (!branch) throw new Error('This repository has no default branch yet.');
    const commitRes = await this.fetchGithubApi(`/repos/${owner}/${repo}/commits/${encodeURIComponent(branch)}`);
    const commit = await commitRes.json();
    if (!commit?.sha) throw new Error('This repository has no commits yet.');
    const url = typeof repoData.html_url === 'string' && repoData.html_url.startsWith('https://') ? repoData.html_url : null;
    return { branch, sha: commit.sha, url };
  }

  async getFileContent(owner: string, repo: string, path: string, ref: string): Promise<string> {
    // Encode each path segment (as BitbucketService does): a "#", "?" or "%" in a file name
    // would otherwise cut the URL short and fetch the wrong thing.
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    const res = await this.fetchGithubApi(`/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`, {
      headers: {
        'Accept': 'application/vnd.github.v3.raw'
      }
    });
    return await res.text();
  }

  async getRepositoryFiles(owner: string, repo: string, commitSha: string, isSupportedFile: (path: string) => boolean): Promise<{ path: string; content: string }[]> {
    // A failed listing is an error, not an empty project: an empty list would report "Nothing to check".
    // A single file that fails to download is skipped below.
    const res = await this.fetchGithubApi(`/repos/${owner}/${repo}/git/trees/${commitSha}?recursive=1`);
    const data = await res.json();
    if (!Array.isArray(data?.tree)) throw new Error('GitHub returned no file list for this commit.');

    const files = data.tree.filter((t: any) => t.type === 'blob' && isSupportedFile(t.path));
    
    const results: { path: string; content: string }[] = [];
    
    // Fetch in small chunks to avoid overwhelming the API
    for (let i = 0; i < files.length; i += 10) {
      const chunk = files.slice(i, i + 10);
      const chunkResults = await Promise.all(chunk.map(async (file: any) => {
        try {
          const content = await this.getFileContent(owner, repo, file.path, commitSha);
          return { path: file.path, content };
        } catch (e) {
          return null;
        }
      }));
      
      for (const r of chunkResults) {
        if (r) results.push(r);
      }
    }
    
    return results;
  }
}
