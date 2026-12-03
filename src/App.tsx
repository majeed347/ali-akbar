import {useEffect, useMemo, useState} from 'react';
import {
  Check,
  Code2,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileCode,
  FolderOpen,
  Globe,
  Lock,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import MobileSimulator from './components/MobileSimulator';

interface ProjectFileEntry {
  path: string;
  name: string;
  size: number;
  group: 'backend' | 'mobile_flutter';
}

interface FilesResponse {
  backend: ProjectFileEntry[];
  mobile_flutter: ProjectFileEntry[];
}

type ActiveTab = 'sandbox' | 'explorer' | 'webapp' | 'guide';
type GroupFilter = 'all' | 'backend' | 'mobile_flutter';

const ORIGINAL_WEBAPP_URL =
  '/assets/aistudio/haji_ali_akbar_enterprises_ledger_admin_rbac_8982f7fd.html';

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`;
  }
  return `${(kb / 1024).toFixed(2)} MB`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('sandbox');
  const [groupFilter, setGroupFilter] = useState<GroupFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [filesData, setFilesData] = useState<FilesResponse>({
    backend: [],
    mobile_flutter: [],
  });
  const [loadingFiles, setLoadingFiles] = useState(true);
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [fileContent, setFileContent] = useState<string>('');
  const [loadingContent, setLoadingContent] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function loadFileTree() {
      setLoadingFiles(true);
      setErrorMessage('');
      try {
        const res = await fetch('/api/project/files');
        if (!res.ok) {
          throw new Error('Failed to load project files.');
        }
        const data = (await res.json()) as FilesResponse;
        if (!cancelled) {
          setFilesData(data);
          const firstFile =
            data.mobile_flutter.find((f) => f.path.endsWith('lib/main.dart')) ||
            data.backend.find((f) => f.path.endsWith('ledger/models.py')) ||
            data.backend[0] ||
            data.mobile_flutter[0];
          if (firstFile) {
            setSelectedPath(firstFile.path);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Could not fetch project tree.'
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingFiles(false);
        }
      }
    }
    loadFileTree();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedPath) {
      return;
    }
    let cancelled = false;
    async function loadFileContent() {
      setLoadingContent(true);
      try {
        const res = await fetch(
          `/api/project/file?path=${encodeURIComponent(selectedPath)}`
        );
        if (!res.ok) {
          throw new Error('Could not open selected file.');
        }
        const data = (await res.json()) as {content: string};
        if (!cancelled) {
          setFileContent(data.content);
        }
      } catch (err) {
        if (!cancelled) {
          setFileContent(
            err instanceof Error ? err.message : 'Unable to read file.'
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingContent(false);
        }
      }
    }
    loadFileContent();
    return () => {
      cancelled = true;
    };
  }, [selectedPath]);

  const filteredFiles = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const all = [
      ...(groupFilter === 'mobile_flutter' ? [] : filesData.backend),
      ...(groupFilter === 'backend' ? [] : filesData.mobile_flutter),
    ];
    if (!query) {
      return all;
    }
    return all.filter((item) => item.path.toLowerCase().includes(query));
  }, [filesData, groupFilter, searchQuery]);

  const selectedFileMeta = useMemo(() => {
    return [...filesData.backend, ...filesData.mobile_flutter].find(
      (f) => f.path === selectedPath
    );
  }, [filesData, selectedPath]);

  const totalBackendBytes = useMemo(
    () => filesData.backend.reduce((sum, f) => sum + f.size, 0),
    [filesData.backend]
  );

  const totalFlutterBytes = useMemo(
    () => filesData.mobile_flutter.reduce((sum, f) => sum + f.size, 0),
    [filesData.mobile_flutter]
  );

  const codeLines = useMemo(() => fileContent.split('\n'), [fileContent]);

  async function handleCopyContent() {
    if (!fileContent) {
      return;
    }
    try {
      await navigator.clipboard.writeText(fileContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-emerald-800 text-white flex items-center justify-center font-bold text-sm tracking-wide shrink-0">
              HAA
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">
                HAJI ALI AKBAR enterprises
              </h1>
              <p className="text-xs text-slate-500">
                Offline-First Flutter App &amp; Django REST Backend Suite
              </p>
            </div>
          </div>

          <nav className="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setActiveTab('sandbox')}
              className={`px-3 py-1.5 rounded-md text-xs sm:text-sm font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'sandbox'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Play className="w-4 h-4 text-emerald-700" />
              Live Mobile &amp; API Preview
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('explorer')}
              className={`px-3 py-1.5 rounded-md text-xs sm:text-sm font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'explorer'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Code2 className="w-4 h-4 text-emerald-700" />
              Source &amp; Downloads
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('webapp')}
              className={`px-3 py-1.5 rounded-md text-xs sm:text-sm font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'webapp'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Globe className="w-4 h-4 text-emerald-700" />
              Original Web App
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('guide')}
              className={`px-3 py-1.5 rounded-md text-xs sm:text-sm font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'guide'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ShieldCheck className="w-4 h-4 text-emerald-700" />
              Setup &amp; Security
            </button>
          </nav>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5">
        {activeTab === 'sandbox' && <MobileSimulator />}
        {activeTab === 'explorer' && (
          <div className="space-y-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
              <div className="grid grid-cols-2 sm:flex sm:items-center gap-4 sm:gap-6">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200">
                    <Database className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Django Backend</div>
                    <div className="text-sm font-semibold text-slate-900">
                      {filesData.backend.length} files ({formatBytes(totalBackendBytes)})
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-md bg-sky-50 text-sky-800 border border-sky-200">
                    <Smartphone className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Flutter Mobile</div>
                    <div className="text-sm font-semibold text-slate-900">
                      {filesData.mobile_flutter.length} files (
                      {formatBytes(totalFlutterBytes)})
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href="/api/download/backend.zip"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-semibold bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-700" />
                  Django (.zip)
                </a>
                <a
                  href="/api/download/flutter.zip"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-semibold bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-sky-700" />
                  Flutter (.zip)
                </a>
                <a
                  href="/api/download/all.zip"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold bg-emerald-800 text-white hover:bg-emerald-900 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Full Suite (.zip)
                </a>
              </div>
            </div>

            {errorMessage && (
              <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg px-4 py-3 text-sm">
                {errorMessage}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <section className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col max-h-[72vh]">
                <div className="p-3 border-b border-slate-200 space-y-2.5 bg-slate-50/70">
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter files by path..."
                      className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-emerald-600"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-1 bg-slate-200/70 p-0.5 rounded-md">
                    {(
                      [
                        {id: 'all', label: 'All'},
                        {id: 'backend', label: 'Django'},
                        {id: 'mobile_flutter', label: 'Flutter'},
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setGroupFilter(item.id)}
                        className={`py-1 rounded text-xs font-medium cursor-pointer transition-colors ${
                          groupFilter === item.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="overflow-y-auto divide-y divide-slate-100">
                  {loadingFiles ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      Loading workspace files...
                    </div>
                  ) : filteredFiles.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      No matching files found.
                    </div>
                  ) : (
                    filteredFiles.map((file) => {
                      const active = file.path === selectedPath;
                      return (
                        <button
                          key={file.path}
                          type="button"
                          onClick={() => setSelectedPath(file.path)}
                          className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                            active
                              ? 'bg-emerald-50 text-emerald-950 border-l-2 border-emerald-700'
                              : 'hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <FileCode
                              className={`w-3.5 h-3.5 shrink-0 ${
                                file.group === 'backend'
                                  ? 'text-emerald-700'
                                  : 'text-sky-700'
                              }`}
                            />
                            <span className="text-xs font-mono truncate">
                              {file.path}
                            </span>
                          </div>
                          <span className="text-[11px] text-slate-400 shrink-0 tabular-nums">
                            {formatBytes(file.size)}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </section>

              <section className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col max-h-[72vh]">
                <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <FolderOpen className="w-4 h-4 text-slate-500 shrink-0" />
                    <span className="text-xs font-mono font-semibold text-slate-800 truncate">
                      {selectedPath || 'Select a file'}
                    </span>
                    {selectedFileMeta && (
                      <span className="text-[11px] text-slate-500 shrink-0">
                        ({formatBytes(selectedFileMeta.size)})
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyContent}
                    disabled={!fileContent || loadingContent}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy
                      </>
                    )}
                  </button>
                </div>

                <div className="overflow-auto flex-1 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed">
                  {loadingContent ? (
                    <div className="p-6 text-slate-400">Reading file...</div>
                  ) : (
                    <table className="w-full border-collapse">
                      <tbody>
                        {codeLines.map((line, index) => (
                          <tr key={index} className="hover:bg-slate-900/70">
                            <td className="select-none text-right pr-3 pl-3 py-0.5 text-slate-500 border-r border-slate-800 w-12 align-top tabular-nums">
                              {index + 1}
                            </td>
                            <td className="pl-3 pr-4 py-0.5 whitespace-pre align-top">
                              {line || ' '}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>
            </div>
          </div>
        )}

        {activeTab === 'webapp' && (
          <div className="space-y-3">
            <div className="bg-white border border-slate-200 rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs sm:text-sm text-slate-600">
                Original Smart Ledger &amp; Transcripts HTML preserved untouched with full parity in the Flutter &amp; Django apps.
              </p>
              <a
                href={ORIGINAL_WEBAPP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-emerald-800 text-white hover:bg-emerald-900 transition-colors"
              >
                Open Fullscreen
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
            <iframe
              src={ORIGINAL_WEBAPP_URL}
              title="HAJI ALI AKBAR enterprises Smart Ledger & Transcripts"
              className="w-full h-[calc(100vh-175px)] bg-white border border-slate-200 rounded-lg"
            />
          </div>
        )}

        {activeTab === 'guide' && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
                <div className="flex items-center gap-2 text-emerald-800 font-semibold text-sm">
                  <Lock className="w-4 h-4" />
                  Encrypted Offline Storage
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Flutter persists all accounts, transactions, brand settings, and pending actions inside an AES-256 SQLCipher SQLite database using a device key stored in Android Keystore / iOS Keychain.
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
                <div className="flex items-center gap-2 text-sky-800 font-semibold text-sm">
                  <RefreshCw className="w-4 h-4" />
                  Automatic Queue &amp; Sync
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Offline entries update local balances immediately using the exact ported calculation engine and enter an encrypted sync queue. Once online, queued items push idempotently to Django and fresh state pulls down.
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
                <div className="flex items-center gap-2 text-amber-800 font-semibold text-sm">
                  <ShieldCheck className="w-4 h-4" />
                  Admin RBAC &amp; Encryption
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Admin creates sub-users with Name, Phone Number, and Password and assigns Cannot See, Can See Only, or Can Edit per tab. Django filters every API &amp; sync payload server-side and encrypts notes, details, and logos with Fernet.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Database className="w-4 h-4 text-emerald-700" />
                  1. Run Django Backend
                </h2>
                <ol className="text-xs text-slate-700 space-y-2 list-decimal pl-4">
                  <li>
                    Copy <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">backend/.env.example</code> to{' '}
                    <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">backend/.env</code> and set{' '}
                    <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">DJANGO_SECRET_KEY</code>,{' '}
                    <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">FIELD_ENCRYPTION_KEY</code>, and{' '}
                    <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">DATABASE_URL</code> (PostgreSQL recommended in production).
                  </li>
                  <li>
                    Install dependencies and apply database migrations:
                    <pre className="mt-1.5 p-2.5 bg-slate-950 text-slate-100 rounded-md font-mono overflow-x-auto">
{`cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python manage.py makemigrations ledger
python manage.py migrate`}
                    </pre>
                  </li>
                  <li>
                    Seed the initial Admin account (via env vars or interactive prompt) and start the API server:
                    <pre className="mt-1.5 p-2.5 bg-slate-950 text-slate-100 rounded-md font-mono overflow-x-auto">
{`python manage.py seed_admin
python manage.py runserver 0.0.0.0:8000`}
                    </pre>
                  </li>
                </ol>
              </section>

              <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-sky-700" />
                  2. Run Flutter Mobile App
                </h2>
                <ol className="text-xs text-slate-700 space-y-2 list-decimal pl-4">
                  <li>
                    Install Flutter packages inside <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">mobile_flutter</code>:
                    <pre className="mt-1.5 p-2.5 bg-slate-950 text-slate-100 rounded-md font-mono overflow-x-auto">
{`cd mobile_flutter
flutter pub get`}
                    </pre>
                  </li>
                  <li>
                    Run on Android Emulator / Device pointing to your Django API URL (HTTPS in production):
                    <pre className="mt-1.5 p-2.5 bg-slate-950 text-slate-100 rounded-md font-mono overflow-x-auto">
{`flutter run --dart-define=API_BASE_URL=http://10.0.2.2:8000`}
                    </pre>
                  </li>
                  <li>
                    Build release APK with your production HTTPS backend endpoint:
                    <pre className="mt-1.5 p-2.5 bg-slate-950 text-slate-100 rounded-md font-mono overflow-x-auto">
{`flutter build apk --release --dart-define=API_BASE_URL=https://api.yourdomain.com`}
                    </pre>
                  </li>
                </ol>
              </section>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
