import type { ComponentProps } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { SourceInspectorPanel } from '@/components/chat/SourceInspectorPanel';

interface ChatSourceInspectorsProps {
  inspectorOpen: boolean;
  mobileInspectorOpen: boolean;
  closeInspector: () => void;
  closeMobileInspector: () => void;
  panelProps: Omit<ComponentProps<typeof SourceInspectorPanel>, 'onClose' | 'isDrawer'>;
}

export function ChatSourceInspectors({
  inspectorOpen, mobileInspectorOpen, closeInspector, closeMobileInspector, panelProps,
}: ChatSourceInspectorsProps) {
  return (
    <>
    <AnimatePresence initial={false}>
      {inspectorOpen && (
        <motion.aside
          key="desktop-inspector"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: 380, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 360, damping: 34 }}
          className="hidden shrink-0 overflow-hidden border-l border-[var(--border-default)] xl:block"
        >
          <div className="h-full w-[380px]">
            <SourceInspectorPanel
                {...panelProps}
                onClose={closeInspector}
            />
          </div>
        </motion.aside>
      )}
    </AnimatePresence>

    <AnimatePresence>
      {mobileInspectorOpen && (
        <motion.div
          key="mobile-inspector-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-40 flex justify-end xl:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Source Verification Drawer"
        >
          <div
            className="fixed inset-0 bg-[#1c1917]/40 backdrop-blur-[2px]"
            onClick={closeMobileInspector}
          />
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 360, damping: 34 }}
            className="relative z-10 h-full w-full max-w-md border-l border-[var(--border-default)] shadow-xl"
          >
            <SourceInspectorPanel
                {...panelProps}
                onClose={closeMobileInspector}
              isDrawer
            />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
    </>
  );
}
