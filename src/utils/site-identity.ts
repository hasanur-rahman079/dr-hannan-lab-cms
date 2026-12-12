/** Resolved media reference from getSiteSettings() */
export interface MediaReference {
	mediaId: string;
	alt?: string;
	url?: string;
}

export interface StarterSiteIdentitySettings {
	title?: string;
	tagline?: string;
	logo?: MediaReference;
	favicon?: MediaReference;
}

const DEFAULT_SITE_TITLE = "My Site";
const DEFAULT_SITE_TAGLINE = "Built with EmDash";
export const FBBL_SITE_TITLE = "Food Biochemistry and Bioinformatics Laboratory";

const fbblLogo = {
	url: "/images/fbbl/fbbl-logo.webp",
	alt: FBBL_SITE_TITLE,
};

export function resolveStarterSiteIdentity(settings?: StarterSiteIdentitySettings) {
	const siteTitle = settings?.title ?? DEFAULT_SITE_TITLE;
	const isFbbl = siteTitle === FBBL_SITE_TITLE;

	return {
		siteTitle,
		siteTagline: settings?.tagline ?? DEFAULT_SITE_TAGLINE,
		siteLogo: settings?.logo?.url ? settings.logo : isFbbl ? fbblLogo : null,
		fallbackFavicon: isFbbl && !settings?.favicon?.url ? "/images/fbbl/fbbl-favicon.png" : null,
	};
}
