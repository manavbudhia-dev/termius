// Spot commands that can destroy data or lock you out of the server, and explain why in plain words.
const RULES = [
  { re: /\brm\s+(?:-\w*\s+)*(?:-\w*r\w*f\w*|-\w*f\w*r\w*|--recursive\s+--force|--force\s+--recursive|-r\s+-f|-f\s+-r)\s+(?:--no-preserve-root\s+)?(\/|\/\*|~\/?|\*|\.\/?\*?|\/(?:etc|usr|var|home|root|boot|bin|lib|opt|srv)\/?)(?:\s|$)/, level: 'high', title: 'Deletes a whole system or home folder', why: 'This removes everything in that folder, including files the server needs to run. It cannot be undone.' },
  { re: /\brm\s+(?:-\w*\s+)*(?:-\w*r\w*|--recursive)\b/, level: 'medium', title: 'Deletes folders and everything inside', why: 'Recursive delete has no Trash. Double-check the path.' },
  { re: /\bdocker\s+(?:compose\s+down\s+.*(?:-v\b|--volumes)|volume\s+(?:rm|prune)|system\s+prune\b.*(?:--volumes|-a))/, level: 'high', title: 'Deletes Docker volumes (app data)', why: 'Volumes hold databases and uploaded files. Removing them erases that data for good.' },
  { re: /\bdocker\s+system\s+prune\b/, level: 'medium', title: 'Removes stopped containers, unused networks and images', why: 'Stopped apps are deleted, not just stopped. Their volumes stay.' },
  { re: /\bdocker\s+(?:rm|container\s+rm)\s+.*-f|\bdocker\s+rm\s+-f/, level: 'medium', title: 'Force-removes a container', why: 'The app goes offline immediately. Data in volumes is kept, data inside the container is lost.' },
  { re: /\b(mkfs(\.\w+)?|wipefs|fdisk|parted)\b|\bdd\b.*\bof=\/dev\//, level: 'high', title: 'Formats or overwrites a disk', why: 'This erases a whole disk or partition.' },
  { re: />\s*\/dev\/(sd|nvme|vd|xvd)/, level: 'high', title: 'Writes directly to a disk device', why: 'This overwrites the disk and destroys the filesystem.' },
  { re: /(?:^|[;&|]\s*|\bsudo\s+)(?:shutdown|poweroff|halt|reboot)\b|(?:^|[;&|]\s*|\bsudo\s+)init\s+[06]\b|\bsystemctl\s+(poweroff|reboot|halt)\b/, level: 'medium', title: 'Shuts down or restarts the server', why: 'Every app on this server goes offline. After a shutdown you have to start the VM from the cloud console.' },
  { re: /\bsystemctl\s+(stop|disable|mask)\s+(ssh|sshd)\b|\bservice\s+ssh\w*\s+stop\b/, level: 'high', title: 'Stops SSH', why: 'You will be locked out of the server. Only the cloud console can get you back in.' },
  { re: /\bufw\s+(enable|reset|default\s+deny)\b/, level: 'high', title: 'Changes the firewall', why: 'If SSH (port 22) is not allowed first, you will be locked out. Run "sudo ufw allow OpenSSH" before enabling.' },
  { re: /\biptables\s+(-F|--flush|-P\s+INPUT\s+DROP|-X)\b|\bnft\s+flush\b/, level: 'high', title: 'Resets firewall rules', why: 'This can block SSH and lock you out, or open ports to the internet.' },
  { re: /\bchmod\s+(-R\s+)?[0-7]*777\s+\/(\s|$)|\bchmod\s+-R\s+\S+\s+\/(etc|usr|var|bin|lib)?(\s|$)|\bchown\s+-R\s+\S+\s+\/(etc|usr|var|bin|lib)?(\s|$)/, level: 'high', title: 'Changes permissions on system folders', why: 'Wrong permissions on system folders can break sudo and SSH.' },
  { re: /\b(drop\s+(database|table|schema)|truncate\s+table)\b/i, level: 'high', title: 'Deletes database data', why: 'Dropped tables and databases are gone unless you have a backup.' },
  { re: /\bgit\s+(reset\s+--hard|clean\s+-\w*f|push\s+.*(--force\b|-f\b))/, level: 'medium', title: 'Throws away code changes', why: 'Uncommitted changes (or remote history, for force-push) are lost.' },
  { re: /\bcrontab\s+-r\b/, level: 'medium', title: 'Deletes all scheduled jobs', why: 'Every cron job for this user is removed (backups, renewals, monitors).' },
  { re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, level: 'high', title: 'Fork bomb', why: 'This freezes the server until it is restarted.' },
  { re: /\b(userdel|deluser)\b|\bpasswd\s+-[dl]\b/, level: 'medium', title: 'Removes or locks a user account', why: 'If it is the account you log in with, you may lose access.' },
  { re: /\bkill(all)?\s+-9\s+(1|-1)\b|\bpkill\s+-9\s+-?(sshd|dockerd|systemd)\b/, level: 'high', title: 'Kills critical system processes', why: 'This can crash the server or drop every connection.' },
  { re: /\bcurl\b[^|]*\|\s*(sudo\s+)?(ba)?sh\b|\bwget\b[^|]*\|\s*(sudo\s+)?(ba)?sh\b/, level: 'medium', title: 'Runs a script downloaded from the internet', why: 'Only do this for sources you trust (e.g. official installers).' },
];

/** Returns {level:'high'|'medium', title, why} for the most serious match, or null. */
export function checkDanger(command) {
  const c = (command || '').trim();
  if (!c || c.startsWith('#')) return null;
  for (const r of RULES) if (r.re.test(c)) return { level: r.level, title: r.title, why: r.why };
  return null;
}
