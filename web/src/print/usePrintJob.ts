import { useCallback, useRef } from 'react';
import { printDocument } from './printDocument';

export function usePrintJob() {
  const ref = useRef<HTMLDivElement>(null);
  const print = useCallback((filename: string, onDone?: () => void) => {
    printDocument(ref.current, filename, onDone);
  }, []);
  return { ref, print };
}
