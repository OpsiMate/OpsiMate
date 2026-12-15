import DOMPurify from 'dompurify';

const HTML_TAG_REGEX = /<\/?[a-z][\s\S]*?>/i;

export const containsHtml = (text: string): boolean => HTML_TAG_REGEX.test(text);

// Plain-text version of possibly-HTML content, for single-line contexts like table cells.
export const stripHtml = (text: string): string => {
	if (!containsHtml(text)) return text;
	const sanitized = DOMPurify.sanitize(text, { ALLOWED_TAGS: [], ALLOWED_ATTR: [] });
	return sanitized.replace(/\s+/g, ' ').trim();
};
