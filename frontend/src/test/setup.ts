import '@testing-library/jest-dom';

// O jsdom não implementa a abertura e o fechamento nativos de <dialog>.
HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
HTMLDialogElement.prototype.close ??= function () { this.open = false; };

// Mock funcional de Storage: mantém valores reais e ainda permite spying nas chamadas
const createStorageMock = (): Storage => {
  const store = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, String(value));
    }),
    removeItem: vi.fn((key: string) => {
      store.delete(key);
    }),
    clear: vi.fn(() => {
      store.clear();
    }),
    key: vi.fn((index: number) => Array.from(store.keys())[index] ?? null),
    get length() {
      return store.size;
    }
  };
};

const localStorageMock = createStorageMock();
const sessionStorageMock = createStorageMock();

global.localStorage = localStorageMock;
global.sessionStorage = sessionStorageMock;

// Mock para crypto.randomUUID
Object.defineProperty(global, 'crypto', {
  value: {
    randomUUID: vi.fn(() => 'mock-uuid-1234-5678-9012')
  }
});

// Mock para navigator.onLine
Object.defineProperty(navigator, 'onLine', {
  writable: true,
  value: true
});

// Mock para console.warn/error to avoid noise in tests
const originalWarn = console.warn;
const originalError = console.error;

// But allow them in development or when explicitly needed
const isDebugMode = process.env.DEBUG_TESTS === 'true';

console.warn = (...args) => {
  if (isDebugMode || args[0]?.includes?.('ReactDOMTestUtils')) {
    originalWarn(...args);
  }
};

console.error = (...args) => {
  if (isDebugMode || args[0]?.includes?.('Warning:')) {
    originalError(...args);
  }
};

// Mock window.location methods
delete (global as any).window.location;
(global as any).window.location = {
  href: 'http://localhost:3000',
  pathname: '/',
  search: '',
  hash: '',
  reload: vi.fn(),
  replace: vi.fn(),
  assign: vi.fn()
};

// Cleanup after each test
afterEach(() => {
  vi.clearAllMocks();
  localStorageMock.clear();
  sessionStorageMock.clear();
});
