// Scripts ZealTerm installs on a server (in ~/.zealterm) for alerts and backups. They run from cron,
// so they keep working when the app is closed. Everything is plain bash + curl.
import NOTIFY_SH from './kit/notify.sh';
import MONITOR_SH from './kit/monitor.sh';
import BACKUP_SH from './kit/backup.sh';
export { NOTIFY_SH, MONITOR_SH, BACKUP_SH };

const q = (s) => `'${String(s ?? '').replace(/'/g, `'\\''`)}'`;
const heredoc = (path, body, mode) => `cat > ${path} <<'ZEALTERM_EOF'\n${body}\nZEALTERM_EOF\n${mode ? `chmod ${mode} ${path}\n` : ''}`;
const cronLine = (schedule, script, tag) =>
  // "|| true": with set -e an empty crontab would abort the group before our line is added
  `{ crontab -l 2>/dev/null | grep -v '# ${tag}' || true; echo "${schedule} bash $HOME/.zealterm/${script} >/dev/null 2>&1 # ${tag}"; } | crontab -`;

export function monitorConf(c) {
  return [`NAME=${q(c.name)}`, `NTFY_URL=${q(c.ntfyUrl)}`, `TG_TOKEN=${q(c.tgToken)}`, `TG_CHAT=${q(c.tgChat)}`, `DISK_MAX=${Number(c.diskMax) || 90}`,
    `MEM_MAX=${Number(c.memMax) || 90}`, `SSL_DAYS=14`, `URLS=${q((c.urls || []).join(' '))}`, `STATUS_URL=${q(c.statusUrl)}`, c.tgApi ? `TG_API=${q(c.tgApi)}` : ''].filter(Boolean).join('\n');
}

/** Shell script that installs/updates alerts on the server. */
export function installMonitorCmd(conf) {
  return [
    'set -e', 'mkdir -p "$HOME/.zealterm"', 'cd "$HOME/.zealterm"',
    heredoc('notify.sh', NOTIFY_SH, '700'), heredoc('monitor.sh', MONITOR_SH, '700'), heredoc('monitor.conf', monitorConf(conf), '600'),
    'command -v crontab >/dev/null || { sudo -n apt-get install -y cron >/dev/null 2>&1 || true; }',
    cronLine('*/5 * * * *', 'monitor.sh', 'zealterm-monitor'),
    'bash monitor.sh; echo MONITOR_INSTALLED',
  ].join('\n');
}
export const uninstallMonitorCmd = `{ crontab -l 2>/dev/null | grep -v '# zealterm-monitor' || true; } | crontab - ; rm -f "$HOME/.zealterm/monitor.sh" "$HOME/.zealterm/monitor.state" "$HOME/.zealterm/status.json"; echo MONITOR_REMOVED`;

export function backupConf(c) {
  // PATHS keeps literal \n separators; backup.sh expands them with printf %b
  return [`PATHS=${q((c.paths || []).join('\\n'))}`, `KEEP=${Number(c.keep) || 7}`, `VOLUMES=${c.volumes ? 1 : 0}`, c.dest ? `DEST=${q(c.dest)}` : '', `RCLONE_REMOTE=${q(c.rclone)}`].filter(Boolean).join('\n');
}
export function installBackupCmd(conf) {
  const [hh, mm] = (conf.time || '02:30').split(':').map((x) => Number(x) || 0);
  return [
    'set -e', 'mkdir -p "$HOME/.zealterm"', 'cd "$HOME/.zealterm"',
    heredoc('backup.sh', BACKUP_SH, '700'), heredoc('backup.conf', backupConf(conf), '600'),
    'command -v crontab >/dev/null || { sudo -n apt-get install -y cron >/dev/null 2>&1 || true; }',
    cronLine(`${mm} ${hh} * * *`, 'backup.sh', 'zealterm-backup'),
    'echo BACKUP_INSTALLED',
  ].join('\n');
}
export const uninstallBackupCmd = `{ crontab -l 2>/dev/null | grep -v '# zealterm-backup' || true; } | crontab - ; rm -f "$HOME/.zealterm/backup.sh"; echo BACKUP_REMOVED`;

/** Read everything the dashboard shows about alerts and backups in one call. */
export const AUTOMATION_PROBE = `
echo @@ZTSTATUS; cat "$HOME/.zealterm/status.json" 2>/dev/null
echo @@ZTALERTS; tail -n 8 "$HOME/.zealterm/alerts.log" 2>/dev/null
echo @@ZTMONCONF; grep -E '^(NTFY_URL|TG_CHAT|URLS|DISK_MAX)=' "$HOME/.zealterm/monitor.conf" 2>/dev/null
echo @@ZTCRON; crontab -l 2>/dev/null | grep zealterm
echo @@ZTBACKUPLOG; tail -n 5 "$HOME/.zealterm/backup.log" 2>/dev/null
echo @@ZTBACKUPCONF; cat "$HOME/.zealterm/backup.conf" 2>/dev/null
echo @@ZTBACKUPS; ls -1d "$HOME/zealterm-backups"/*/ 2>/dev/null | tail -n 10 | while read -r d; do echo "$(basename "$d")|$(du -sh "$d" 2>/dev/null | cut -f1)"; done
echo @@ZTEND`;
