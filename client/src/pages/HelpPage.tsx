import React, { useEffect, useState } from 'react';
import { Field } from '../components/ui/Field';
import { PageHead } from '../components/ui/PageHead';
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
    )
      .then((res) => {
        if (active) setArticles(res.articles);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [query]);

  return (
    <div className="page page-narrow">
      <PageHead title="Help">
        <button type="button" onClick={onReplayTour} className="btn btn-quiet">
          Take the tour
        </button>
      </PageHead>
      <Field label="Search" type="search" value={query} onChange={setQuery} />
      {articles.length === 0 ? (
        <p className="mt-8 text-soft">{query ? `Nothing found for "${query}".` : ''}</p>
      ) : (
        <div className="mt-4">
          {articles.map(({ id, title, body }) => (
            <article key={id} className="border-b border-line py-6 last:border-0">
              <h2 className="font-title text-[22px] font-semibold">{title}</h2>
              <p className="mt-1.5 max-w-[75ch] text-soft">{body}</p>
            </article>
          ))}
        </div>
      )}
    </div>
  );
};
