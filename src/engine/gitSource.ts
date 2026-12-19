import type { GitProviderKind, GitRemoteEntry, GitSourceConfig } from '../types';

export interface ParsedGitSourceUrl {
  provider: GitProviderKind;
  origin: string;
  owner: string;
  repo: string;
  branch: string;
  subPath: string;
  suggestedName: string;
}

export interface GitSyncResult {
  branch: string;
  entries: GitRemoteEntry[];
  truncated: boolean;
  totalAtexInRepo: number;
}

const SCORE_FILE_RE = /\.(atex|alphatex)$/i;
const MAX_SCORE_BYTES = 2 * 1024 * 1024;
const MAX_GITEA_TREE_PAGES = 12;

export const DEFAULT_OFFICIAL_GIT_SOURCE_ID = 'builtin-resona-collections';

export function createDefaultOfficialGitSource(): GitSourceConfig {
  return {
    id: DEFAULT_OFFICIAL_GIT_SOURCE_ID,
    name: 'Resona 官方公版曲库',
    provider: 'github',
    origin: 'https://github.com',
    owner: 'qrzbing',
    repo: 'resona-collections',
    branch: 'master',
    subPath: '',
    useChinaMirror: true,
    entries: [],
  };
}

export function isSameGitRepo(
  a: Pick<GitSourceConfig, 'provider' | 'origin' | 'owner' | 'repo' | 'subPath'>,
  b: Pick<GitSourceConfig, 'provider' | 'origin' | 'owner' | 'repo' | 'subPath'>,
): boolean {
  return (
    a.provider === b.provider &&
    a.origin.toLowerCase() === b.origin.toLowerCase() &&
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.repo.toLowerCase() === b.repo.toLowerCase() &&
    (a.subPath || '').toLowerCase() === (b.subPath || '').toLowerCase()
  );
}

function safeDecodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function normalizeSubPath(raw: string): string {
  const cleaned = raw
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && s !== '.' && s !== '..');
  if (cleaned.length > 0 && SCORE_FILE_RE.test(cleaned[cleaned.length - 1])) {
    cleaned.pop();
  }
  return cleaned.join('/');
}

function encodeRepoPath(p: string): string {
  return p
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function decodeBase64Utf8(b64: string): string {
  const cleaned = b64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export function isLocalhostHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * Parses a GitHub or self-hosted Gitea/Forgejo repository or subdirectory URL.
 * Supports:
 * - https://github.com/owner/repo
 * - https://github.com/owner/repo/tree/main/hoyomix/fontaine
 * - https://github.com/owner/repo/hoyomix (shorthand subdir)
 * - https://git.example.com/owner/repo
 * - https://git.example.com/owner/repo/src/branch/main/hoyomix
 * - https://git.example.com/owner/repo/hoyomix (shorthand subdir)
 */
export function parseGitSourceUrl(
  rawInput: string,
  providerOverride: 'auto' | GitProviderKind = 'auto',
): ParsedGitSourceUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('请输入 GitHub 或自建 Gitea 仓库/子目录链接');
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error('链接格式无效，请输入完整的仓库地址（如 https://github.com/user/repo）');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议的仓库链接');
  }

  const hostLower = url.hostname.toLowerCase();
  const isGithubHost = hostLower === 'github.com' || hostLower === 'www.github.com';
  const provider: GitProviderKind =
    providerOverride === 'auto' ? (isGithubHost ? 'github' : 'gitea') : providerOverride;

  const origin = provider === 'github' && isGithubHost ? 'https://github.com' : url.origin;

  const segments = url.pathname
    .split('/')
    .map((s) => safeDecodeSegment(s.trim()))
    .filter(Boolean);

  if (segments.length < 2) {
    throw new Error('仓库地址需至少包含「用户名/仓库名」，例如 https://github.com/user/my-music');
  }

  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, '');
  if (!owner || !repo) {
    throw new Error('无法解析仓库所有者或仓库名称');
  }

  const rest = segments.slice(2);
  let branch = '';
  let subParts: string[] = [];

  if (rest.length > 0) {
    if (provider === 'github') {
      if ((rest[0] === 'tree' || rest[0] === 'blob') && rest.length >= 2) {
        branch = rest[1];
        subParts = rest[0] === 'blob' ? rest.slice(2, -1) : rest.slice(2);
      } else {
        // Shorthand: https://github.com/owner/repo/hoyomix[/sub]
        subParts = rest;
      }
    } else {
      // Gitea / Forgejo native URLs: /src/branch/<branch>/<sub...>, /src/tag/<tag>/<sub...>, /raw/branch/...
      if (
        (rest[0] === 'src' || rest[0] === 'raw') &&
        (rest[1] === 'branch' || rest[1] === 'tag' || rest[1] === 'commit') &&
        rest.length >= 3
      ) {
        branch = rest[2];
        subParts = rest.slice(3);
      } else if ((rest[0] === 'tree' || rest[0] === 'blob') && rest.length >= 2) {
        branch = rest[1];
        subParts = rest[0] === 'blob' ? rest.slice(2, -1) : rest.slice(2);
      } else {
        // Shorthand: https://git.example.com/owner/repo/hoyomix[/sub]
        subParts = rest;
      }
    }
  }

  const subPath = normalizeSubPath(subParts.join('/'));
  const suggestedName = subPath ? `${repo} / ${subPath}` : `${owner}/${repo}`;

  return {
    provider,
    origin,
    owner,
    repo,
    branch,
    subPath,
    suggestedName,
  };
}

export function formatGitSourceUrl(source: Pick<GitSourceConfig, 'provider' | 'origin' | 'owner' | 'repo' | 'branch' | 'subPath'>): string {
  const base = `${source.origin}/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}`;
  if (!source.branch && !source.subPath) return base;
  if (!source.branch && source.subPath) {
    return `${base}/${encodeRepoPath(source.subPath)}`;
  }
  if (source.provider === 'github') {
    return source.subPath
      ? `${base}/tree/${encodeRepoPath(source.branch)}/${encodeRepoPath(source.subPath)}`
      : `${base}/tree/${encodeRepoPath(source.branch)}`;
  }
  return source.subPath
    ? `${base}/src/branch/${encodeRepoPath(source.branch)}/${encodeRepoPath(source.subPath)}`
    : `${base}/src/branch/${encodeRepoPath(source.branch)}`;
}

export function buildGiteaCorsSnippet(): string {
  const currentOrigin =
    typeof window !== 'undefined' && window.location?.origin?.startsWith('http')
      ? window.location.origin
      : 'https://resona.honkai.today';
  return `[cors]
ENABLED = true
ALLOW_DOMAIN = ${currentOrigin}
METHODS = GET,HEAD,OPTIONS
HEADERS = Authorization,Content-Type`;
}

function assertNoMixedContent(origin: string): void {
  if (typeof window === 'undefined') return;
  if (window.location.protocol !== 'https:') return;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'http:' && !isLocalhostHost(parsed.hostname)) {
      throw new Error(
        `当前页面为 HTTPS，浏览器禁止访问明文 HTTP 仓库（${origin}）。请为内网 Gitea 启用 HTTPS（例如 Tailscale HTTPS 或内网域名证书）。`,
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('浏览器禁止访问')) {
      throw err;
    }
  }
}

function buildApiHeaders(source: GitSourceConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept:
      source.provider === 'github'
        ? 'application/vnd.github+json'
        : 'application/json',
  };
  const tok = source.token?.trim();
  if (tok) {
    headers.Authorization =
      source.provider === 'github' ? `Bearer ${tok}` : `token ${tok}`;
  }
  return headers;
}

function describeHttpError(source: GitSourceConfig, status: number, resp?: Response): Error {
  const host = (() => {
    try {
      return new URL(source.origin).host;
    } catch {
      return source.origin;
    }
  })();

  if (status === 401) {
    return new Error(`认证失败（HTTP 401）：请检查 ${host} 的 Access Token 是否有效`);
  }
  if (status === 403) {
    const remaining = resp?.headers.get('x-ratelimit-remaining');
    if (source.provider === 'github' && remaining === '0') {
      return new Error(
        'GitHub 匿名 API 限额已用尽（60 次/小时）。请填写一个只读 Personal Access Token 以解锁 5,000 次/小时限额。',
      );
    }
    return new Error(
      `无权限访问仓库（HTTP 403）：若为私有仓库，请填写具有仓库只读权限的 Access Token`,
    );
  }
  if (status === 404) {
    const hint = source.token?.trim()
      ? '请核对仓库名、分支名或子目录路径是否正确'
      : '请核对仓库名与分支名；若为私有仓库，请填写只读 Access Token';
    return new Error(`未找到目标仓库或分支（HTTP 404）：${hint}`);
  }
  return new Error(`远程 Git 接口请求失败（HTTP ${status}）`);
}

function describeNetworkError(source: GitSourceConfig, err: unknown): Error {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return err;
  }
  if (err instanceof Error && !/failed to fetch|load failed|networkerror/i.test(err.message)) {
    return err;
  }
  if (source.provider === 'gitea') {
    const currentOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://resona.honkai.today';
    return new Error(
      `无法连接到 ${source.origin}（可能被浏览器 CORS 拦截或内网/Tailscale 未连通）。请确认：① 当前设备已连入内网/VPN；② Gitea app.ini 已开启 [cors] 并允许 ${currentOrigin}。`,
    );
  }
  return new Error(
    '无法连接到 GitHub API（网络受限或超时）。请检查网络连接，或在编辑源时开启「国内加速镜像」。',
  );
}

interface RawTreeItem {
  path?: string;
  type?: string;
  sha?: string;
  size?: number;
}

function buildEntriesFromTree(
  rawItems: RawTreeItem[],
  subPath: string,
): { entries: GitRemoteEntry[]; totalAtexInRepo: number } {
  const normalizedSub = normalizeSubPath(subPath);
  const prefix = normalizedSub ? `${normalizedSub}/` : '';
  const entries: GitRemoteEntry[] = [];
  let totalAtexInRepo = 0;

  for (const item of rawItems) {
    if (item.type !== 'blob' || typeof item.path !== 'string') continue;
    if (!SCORE_FILE_RE.test(item.path)) continue;
    const size = typeof item.size === 'number' ? item.size : 0;
    if (size > MAX_SCORE_BYTES) continue;

    totalAtexInRepo += 1;

    if (prefix && !item.path.startsWith(prefix)) continue;

    const relPath = prefix ? item.path.slice(prefix.length) : item.path;
    if (!relPath) continue;

    const slashIdx = relPath.lastIndexOf('/');
    const folder = slashIdx >= 0 ? relPath.slice(0, slashIdx) : '';
    const fileName = slashIdx >= 0 ? relPath.slice(slashIdx + 1) : relPath;
    const name = fileName.replace(SCORE_FILE_RE, '').trim() || fileName;

    entries.push({
      path: item.path,
      folder,
      name,
      fileName,
      sha: typeof item.sha === 'string' ? item.sha : `${item.path}:${size}`,
      size,
    });
  }

  entries.sort((a, b) => {
    if (a.folder !== b.folder) {
      if (!a.folder) return -1;
      if (!b.folder) return 1;
      return a.folder.localeCompare(b.folder, 'zh-CN', { numeric: true });
    }
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
  });

  return { entries, totalAtexInRepo };
}

async function resolveDefaultBranch(
  source: GitSourceConfig,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<string> {
  const apiUrl =
    source.provider === 'github'
      ? `https://api.github.com/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}`
      : `${source.origin}/api/v1/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}`;

  const resp = await fetch(apiUrl, { headers, signal, cache: 'no-store' });
  if (!resp.ok) {
    throw describeHttpError(source, resp.status, resp);
  }
  const data = (await resp.json()) as { default_branch?: string };
  return (typeof data.default_branch === 'string' && data.default_branch.trim()) || 'main';
}

/**
 * Indexes all `.atex` / `.alphatex` score files inside a GitHub or Gitea/Forgejo
 * repository (optionally scoped to `source.subPath`), using 1 recursive tree call
 * (with automatic pagination on Gitea when repos have >1,000 entries).
 */
export async function syncGitSourceIndex(
  source: GitSourceConfig,
  signal?: AbortSignal,
): Promise<GitSyncResult> {
  assertNoMixedContent(source.origin);
  const headers = buildApiHeaders(source);

  try {
    const branch =
      source.branch.trim() || (await resolveDefaultBranch(source, headers, signal));

    if (source.provider === 'github') {
      const treeUrl = `https://api.github.com/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
      const resp = await fetch(treeUrl, { headers, signal, cache: 'no-store' });
      if (!resp.ok) {
        throw describeHttpError(source, resp.status, resp);
      }
      const data = (await resp.json()) as { tree?: RawTreeItem[]; truncated?: boolean };
      const { entries, totalAtexInRepo } = buildEntriesFromTree(
        Array.isArray(data.tree) ? data.tree : [],
        source.subPath,
      );
      return {
        branch,
        entries,
        truncated: Boolean(data.truncated),
        totalAtexInRepo,
      };
    }

    // Gitea / Forgejo recursive tree (supports pagination when total_count exceeds page size)
    const collected: RawTreeItem[] = [];
    let truncated = false;
    for (let page = 1; page <= MAX_GITEA_TREE_PAGES; page += 1) {
      const treeUrl = `${source.origin}/api/v1/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/git/trees/${encodeURIComponent(branch)}?recursive=true&per_page=1000&page=${page}`;
      const resp = await fetch(treeUrl, { headers, signal, cache: 'no-store' });
      if (!resp.ok) {
        throw describeHttpError(source, resp.status, resp);
      }
      const data = (await resp.json()) as {
        tree?: RawTreeItem[];
        truncated?: boolean;
        total_count?: number;
      };
      const items = Array.isArray(data.tree) ? data.tree : [];
      collected.push(...items);
      truncated = Boolean(data.truncated);

      const hasMoreByCount =
        typeof data.total_count === 'number' && collected.length < data.total_count;
      if (items.length === 0 || (!hasMoreByCount && !truncated)) {
        break;
      }
      if (page === MAX_GITEA_TREE_PAGES) {
        truncated = true;
      }
    }

    const { entries, totalAtexInRepo } = buildEntriesFromTree(collected, source.subPath);
    return {
      branch,
      entries,
      truncated,
      totalAtexInRepo,
    };
  } catch (err) {
    throw describeNetworkError(source, err);
  }
}

function assertTextNotHtmlLogin(text: string): string {
  const head = text.trimStart().slice(0, 120).toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) {
    throw new Error('服务器返回了 HTML 登录页而非曲谱文本，请检查私有仓库 Token 或反向代理认证配置');
  }
  return text.replace(/^\uFEFF/, '');
}

/**
 * Fetches raw `.atex` text for a single entry from GitHub or Gitea/Forgejo.
 * - GitHub public: raw.githubusercontent.com (with optional China gh-proxy mirrors, 0 API quota used)
 * - GitHub private (with token): GitHub Contents API (`application/vnd.github.raw+json`)
 * - Gitea/Forgejo: `/api/v1/repos/.../raw/{path}?ref={branch}` with `/contents/` base64 fallback
 */
export async function fetchGitRawScore(
  source: GitSourceConfig,
  entry: GitRemoteEntry,
  signal?: AbortSignal,
): Promise<string> {
  assertNoMixedContent(source.origin);
  const branch = source.branch.trim() || 'main';
  const tok = source.token?.trim();

  try {
    if (source.provider === 'github') {
      if (tok) {
        const contentsUrl = `https://api.github.com/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/contents/${encodeRepoPath(entry.path)}?ref=${encodeURIComponent(branch)}`;
        const resp = await fetch(contentsUrl, {
          headers: {
            Accept: 'application/vnd.github.raw+json',
            Authorization: `Bearer ${tok}`,
          },
          signal,
          cache: 'no-store',
        });
        if (!resp.ok) {
          throw describeHttpError(source, resp.status, resp);
        }
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('application/json')) {
          const json = (await resp.json()) as { content?: string; encoding?: string };
          if (typeof json.content === 'string' && json.encoding === 'base64') {
            return assertTextNotHtmlLogin(decodeBase64Utf8(json.content));
          }
        }
        return assertTextNotHtmlLogin(await resp.text());
      }

      const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/${encodeRepoPath(branch)}/${encodeRepoPath(entry.path)}`;
      const candidates = source.useChinaMirror
        ? [
            `https://cdn.gh-proxy.org/${rawUrl}`,
            `https://hk.gh-proxy.org/${rawUrl}`,
            rawUrl,
          ]
        : [rawUrl];

      let lastStatus = 0;
      for (const candidate of candidates) {
        try {
          const resp = await fetch(candidate, { signal, cache: 'no-store' });
          if (resp.ok) {
            return assertTextNotHtmlLogin(await resp.text());
          }
          lastStatus = resp.status;
        } catch (err) {
          if (signal?.aborted) throw err;
        }
      }
      if (lastStatus > 0) {
        throw describeHttpError(source, lastStatus);
      }
      throw new Error('拉取远程曲谱失败，请检查网络连接');
    }

    // Gitea / Forgejo
    const headers: Record<string, string> = {};
    if (tok) {
      headers.Authorization = `token ${tok}`;
    }

    const rawApiUrl = `${source.origin}/api/v1/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/raw/${encodeRepoPath(entry.path)}?ref=${encodeURIComponent(branch)}`;
    const rawResp = await fetch(rawApiUrl, { headers, signal, cache: 'no-store' });
    if (rawResp.ok) {
      return assertTextNotHtmlLogin(await rawResp.text());
    }

    // Fallback to /contents/ endpoint for older Gitea instances
    if (rawResp.status === 400 || rawResp.status === 404) {
      const contentsUrl = `${source.origin}/api/v1/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/contents/${encodeRepoPath(entry.path)}?ref=${encodeURIComponent(branch)}`;
      const cResp = await fetch(contentsUrl, {
        headers: { ...headers, Accept: 'application/json' },
        signal,
        cache: 'no-store',
      });
      if (cResp.ok) {
        const json = (await cResp.json()) as { content?: string; encoding?: string };
        if (typeof json.content === 'string') {
          return assertTextNotHtmlLogin(decodeBase64Utf8(json.content));
        }
      }
    }

    throw describeHttpError(source, rawResp.status, rawResp);
  } catch (err) {
    throw describeNetworkError(source, err);
  }
}
