import React from 'react';
import type { Paragraph, Provider, ReaderPreferences } from '../../types';
import { ParagraphCard } from './ParagraphCard';

interface FlowBilingualViewProps {
  paperId: string;
  paragraphs: Paragraph[];
  prefs: ReaderPreferences;
  providers: Provider[];
  activeProviderId?: string;
  paraStates: Record<string, { loading: boolean; text: string; error?: string }>;
  searchQuery?: string;
  highlightedParaId?: string | null;
  onTranslate: (paragraphId: string, providerId?: string) => void;
  onUpdateParagraph: (
    paragraphId: string,
    payload: Partial<{ note: string; is_bookmarked: boolean }>
  ) => Promise<void>;
}

export const FlowBilingualView: React.FC<FlowBilingualViewProps> = ({
  paperId,
  paragraphs,
  prefs,
  providers,
  activeProviderId,
  paraStates,
  searchQuery,
  highlightedParaId,
  onTranslate,
  onUpdateParagraph,
}) => {
  return (
    <div className="mx-auto max-w-3xl space-y-3 rounded-2xl bg-[var(--r-paper)] px-4 py-6 shadow-xs ring-1 ring-[var(--r-border)] sm:px-8 sm:py-8">
      {paragraphs.map((p) => {
        const st = paraStates[p.id];
        return (
          <ParagraphCard
            key={p.id}
            paperId={paperId}
            paragraph={p}
            prefs={prefs}
            providers={providers}
            activeProviderId={activeProviderId}
            translating={st?.loading}
            streamingText={st?.text}
            error={st?.error}
            searchQuery={searchQuery}
            highlighted={highlightedParaId === p.id}
            onTranslate={onTranslate}
            onUpdateParagraph={onUpdateParagraph}
          />
        );
      })}
    </div>
  );
};
