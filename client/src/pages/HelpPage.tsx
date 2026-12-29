import React, { useEffect, useState } from 'react';
import { Search, Sparkles } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface HelpArticle {
  id: string;
  title: string;
  category: string;
  body: string;
}

export const HelpPage: React.FC<{ onReplayTour: () => void }> = ({ onReplayTour }) => {
  const [query, setQuery] = useState('');
  const [articles, setArticles] = useState<HelpArticle[]>([]);

  useEffect(() => {
    let active = true;
    apiRequest<{ articles: HelpArticle[] }>(
      `/api/help/search?q=${encodeURIComponent(query)}`,
    ).then((res) => {
      if (active) setArticles(res.articles);
    });
    return () => {
      active = false;
    };
  }, [query]);

  return (
    <div className="page page-narrow">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title">Help</h1>
        </div>
        <button
          type="button"
          onClick={onReplayTour}
          className="btn btn-quiet"
        >
          <Sparkles className="h-3.5 w-3.5 text-gold" /> Start guided tour
        </button>
      </div>

      <div className="relative mb-6">
        <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
        <input
          type="search"
          aria-label="Search help articles"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search GitHub OAuth, SonarQube, Developer Mode, safety rules…"
          className="rounded w-full border border-line bg-page py-3 pl-10 pr-4 text-sm text-ink focus:border-fill focus:outline-none"
        />
      </div>

      <div className="space-y-4">
        {articles.length === 0 ? (
          <p className="text-sm text-soft">No help articles matched "{query}".</p>
        ) : (
          articles.map((art) => (
            <article key={art.id} className="surface p-5">
              <span className="tabular-nums text-xs text-gold">
                {art.category}
              </span>
              <h2 className="font-title mt-1 text-base font-semibold text-ink">
                {art.title}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-soft">{art.body}</p>
            </article>
          ))
        )}
      </div>
    </div>
  );
};
