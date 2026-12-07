import { readFile, stat } from 'node:fs/promises';
import type { ApiSpend } from '../shared/usage.js';

export type ApiCostsConfig = { keyFile: string; projectId?: string };
const daySeconds = 86_400;

export class ApiCostsReader {
  private cached?: Extract<ApiSpend, { status: 'ready' }>;
  private reading?: Promise<ApiSpend>;

  constructor(private readonly config?: ApiCostsConfig, private readonly transport = fetch, private readonly clock = Date.now) {}

  read(): Promise<ApiSpend> {
    if (!this.config) return Promise.resolve({ status: 'not-configured' });
    if (this.cached && this.clock() - this.cached.capturedAt < 60_000) return Promise.resolve(this.cached);
    if (!this.reading) {
      this.reading = this.load(this.config).catch((): ApiSpend => ({ status: 'unavailable' }))
        .finally(() => { this.reading = undefined; });
    }
    return this.reading;
  }

  private async load(config: ApiCostsConfig): Promise<ApiSpend> {
    const file = await stat(config.keyFile);
    if (!file.isFile() || file.size > 4096) throw new Error('API billing credential unavailable');
    const key = (await readFile(config.keyFile, 'utf8')).trim();
    if (!/^[\x21-\x7e]{10,4096}$/.test(key)) throw new Error('API billing credential unavailable');
    const capturedAt = this.clock();
    const now = new Date(capturedAt);
    const today = Math.floor(capturedAt / (daySeconds * 1000)) * daySeconds;
    const sevenDays = today - 6 * daySeconds;
    const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000;
    const url = new URL('https://api.openai.com/v1/organization/costs');
    url.searchParams.set('start_time', String(Math.min(sevenDays, monthStart)));
    url.searchParams.set('end_time', String(Math.floor(capturedAt / 1000)));
    url.searchParams.set('bucket_width', '1d');
    url.searchParams.set('limit', '35');
    if (config.projectId) url.searchParams.append('project_ids[]', config.projectId);
    const totals = new Map<string, { currency: string; today: number; sevenDays: number; monthToDate: number }>();
    for (let page = 0; page < 4; page++) {
      const response = await this.transport(url, { headers:{ Authorization:`Bearer ${key}`, Accept:'application/json' },
        signal:AbortSignal.timeout(7_000), redirect:'error' });
      if (!response.ok) throw new Error('API billing unavailable');
      const body = await response.json() as { data?: unknown; has_more?: boolean; next_page?: unknown } | null;
      if (!Array.isArray(body?.data)) throw new Error('Invalid API billing response');
      for (const bucket of body.data) {
        if (!Number.isSafeInteger(bucket?.start_time) || !Array.isArray(bucket.results)) throw new Error('Invalid API billing bucket');
        if (bucket.start_time > today) continue;
        for (const row of bucket.results) {
          const { currency, value } = row?.amount ?? {};
          if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency) || !Number.isFinite(value)) {
            throw new Error('Invalid API billing amount');
          }
          const iso = currency.toUpperCase();
          const total = totals.get(iso) ?? { currency: iso, today: 0, sevenDays: 0, monthToDate: 0 };
          if (bucket.start_time >= today) total.today += value;
          if (bucket.start_time >= sevenDays) total.sevenDays += value;
          if (bucket.start_time >= monthStart) total.monthToDate += value;
          totals.set(iso, total);
        }
      }
      if (!body.has_more) {
        this.cached = { status:'ready', scope:config.projectId ? 'project' : 'organization', capturedAt, amounts:[...totals.values()] };
        return this.cached;
      }
      if (typeof body.next_page !== 'string' || !body.next_page || url.searchParams.get('page') === body.next_page) {
        throw new Error('Invalid API billing pagination');
      }
      url.searchParams.set('page', body.next_page);
    }
    throw new Error('API billing result is incomplete');
  }
}
