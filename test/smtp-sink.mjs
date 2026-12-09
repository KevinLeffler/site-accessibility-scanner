// Fake mail server for tests: saves each message to test/mail-N.eml. Never sends anything.
import { createServer } from 'node:net';
import { writeFileSync } from 'node:fs';
let n = 0;
const srv = createServer((s) => {
  let data = false, buf = '';
  s.write('220 sink ESMTP\r\n');
  s.on('data', (d) => {
    buf += d.toString();
    for (;;) {
      if (data) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        writeFileSync(`test/mail-${++n}.eml`, buf.slice(0, end));
        buf = buf.slice(end + 5); data = false; s.write('250 OK\r\n');
        continue;
      }
      const i = buf.indexOf('\r\n');
      if (i < 0) return;
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO') s.write('250-sink\r\n250 AUTH PLAIN LOGIN\r\n');
      else if (cmd === 'AUTH') s.write('235 OK\r\n');
      else if (cmd === 'DATA') { data = true; s.write('354 go\r\n'); }
      else if (cmd === 'QUIT') s.end('221 bye\r\n');
      else s.write('250 OK\r\n');
    }
  });
});
srv.listen(2525, '127.0.0.1');
setTimeout(() => process.exit(0), 180000);
