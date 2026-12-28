// Absolute times, on a 12-hour clock in the browser's own time zone.
const full = new Intl.DateTimeFormat(undefined, { hourCycle: 'h12', dateStyle: 'medium', timeStyle: 'medium' });
const precise = new Intl.DateTimeFormat(undefined, { hourCycle: 'h12', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });

export const formatTime = (ts) => (ts ? full.format(new Date(ts)) : '');

// Kubernetes prefixes log lines with an RFC 3339 time when timestamps are on.
export const formatLogLine = (line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)/, (ts) => precise.format(new Date(ts)));

// The browser's zone as an offset, such as GMT+5:30.
export const zoneOffset = () => new Intl.DateTimeFormat('en', { timeZoneName: 'shortOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName').value;
