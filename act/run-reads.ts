import { siteNameIn } from './guarded-site-name.js';

/** The sites whose pages reached the model during one run, kept so a later run can tell whether an earlier run's answer may travel with it. */
export class RunReads {
  private readonly sites = new Set<string>();

  constructor(private readonly guarded?: ReadonlySet<string>) {}

  /** Counts the site of `url`; an address with no site (a blank page, an internal one) counts for nothing. */
  note(url: string | undefined): void {
    const site = url ? siteNameIn(url, this.guarded) : null;
    if (site) this.sites.add(site);
  }

  /** The sites read so far, in the order they were first read. */
  list(): string[] {
    return [...this.sites];
  }

  /** `report` with every event carrying the sites read up to and including it, so the run's last event holds the whole set. */
  stamp<P extends { digestSummary: { url: string } }>(report: (p: P & { readSites?: string[] }) => void): (p: P) => void {
    return (p) => {
      this.note(p.digestSummary.url);
      report({ ...p, readSites: this.list() });
    };
  }
}
