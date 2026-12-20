export interface ValidationRule {
	id: string;
	label: string;
	validator: (value: string) => boolean;
	errorMessage?: string;
}
