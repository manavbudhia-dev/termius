import { checkDanger } from '../app/src/danger.js';
const cases = {
  'rm -rf /': 'high', 'sudo rm -rf ~/': 'high', 'rm -rf *': 'high', 'rm -rf node_modules': 'medium', 'rm file.txt': null, 'rm -r old': 'medium',
  'docker compose down -v': 'high', 'docker volume prune -f': 'high', 'docker system prune -a --volumes': 'high', 'docker system prune': 'medium', 'docker rm -f clinic-token': 'medium',
  'docker compose down': null, 'docker ps': null, 'sudo reboot': 'medium', 'sudo systemctl stop ssh': 'high', 'sudo ufw enable': 'high', 'sudo ufw allow 22': null,
  'git reset --hard HEAD~1': 'medium', 'git push origin main': null, 'git push -f origin main': 'medium', 'curl -fsSL https://get.docker.com | sudo sh': 'medium',
  'echo reboot later': null, 'sudo shutdown -h now': 'medium', 'ls; reboot': 'medium', 'grep -r foo .': null, 'mysql -e "DROP DATABASE app"': 'high', 'crontab -l': null, 'crontab -r': 'medium', 'ls -la /': null,
};
let bad = 0;
for (const [cmd, want] of Object.entries(cases)) { const got = checkDanger(cmd)?.level ?? null; if (got !== want) { bad++; console.log('MISMATCH', JSON.stringify(cmd), 'want', want, 'got', got); } }
console.log(bad ? `${bad} mismatches` : 'all danger cases ok');
