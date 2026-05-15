import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const specTemplatePath = path.join(
  desktopRoot,
  'node_modules',
  'electron-installer-redhat',
  'resources',
  'spec.ejs',
);

const oldLine = "cp <%= process.platform === 'darwin' ? '-R' : '-r' %> usr/* %{buildroot}/usr/";
const newLine =
  "cp <%= process.platform === 'darwin' ? '-R' : '-r' %> %{_topdir}/BUILD/usr/* %{buildroot}/usr/";

if (!fs.existsSync(specTemplatePath)) {
  throw new Error(`electron-installer-redhat spec template is missing: ${specTemplatePath}`);
}

const source = fs.readFileSync(specTemplatePath, 'utf8');
if (source.includes(newLine)) {
  process.stdout.write('electron-installer-redhat RPM template is already patched for RPM 6.\n');
  process.exit(0);
}

if (!source.includes(oldLine)) {
  throw new Error('electron-installer-redhat spec template did not match the expected RPM copy line.');
}

fs.writeFileSync(specTemplatePath, source.replace(oldLine, newLine), 'utf8');
process.stdout.write('Patched electron-installer-redhat RPM template for RPM 6 build directories.\n');
