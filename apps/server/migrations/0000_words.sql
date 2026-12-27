-- What texts are found by: their words in lower case, without accents. The names are written in full, or a backup could
-- not be restored.
create function public.words(value text) returns text[] language sql immutable parallel safe as $$
	select array(select distinct w from regexp_split_to_table(
		lower(translate(regexp_replace(normalize(value, NFD), '[\u0300-\u036f]', '', 'g'), 'đĐ', 'dd')),
		'[^a-z0-9]+') w where w <> '')
$$;
--> statement-breakpoint
create function public.item_words(value text, refs text[]) returns text[] language sql immutable parallel safe as $$
	select public.words(value || ' ' || array_to_string(refs, ' '))
$$;
--> statement-breakpoint
create function public.answer_words(payload json) returns text[] language sql immutable parallel safe as $$
	select public.words(string_agg(c->>'text', ' ')) from json_array_elements(payload->'content') c where c->>'type' = 'text'
$$;
