import React from 'react';

const BugIDELogo = ({className, alt}) => (
    <span
        className={className}
        role="img"
        aria-label={alt}
        style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.3rem',
            lineHeight: 1,
            height: '28px'
        }}
    >
        <svg
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 512 512"
            width="22"
            height="22"
            style={{flex: '0 0 auto'}}
        >
            <defs>
                <linearGradient id="bugideBody" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#f7c948"/>
                    <stop offset="0.55" stopColor="#e8a020"/>
                    <stop offset="1" stopColor="#c97a10"/>
                </linearGradient>
                <linearGradient id="bugideLeaf" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#5cb84a"/>
                    <stop offset="1" stopColor="#2e7d32"/>
                </linearGradient>
            </defs>
            <ellipse cx="256" cy="330" rx="150" ry="160" fill="url(#bugideBody)"/>
            <g stroke="#a35c0e" strokeWidth="10" strokeLinecap="round" opacity="0.55" fill="none">
                <path d="M120 240 L392 420"/>
                <path d="M160 200 L352 460"/>
                <path d="M200 170 L312 490"/>
                <path d="M80 290 L272 490"/>
                <path d="M112 220 L232 470"/>
                <path d="M392 240 L120 420"/>
                <path d="M352 200 L160 460"/>
                <path d="M312 170 L200 490"/>
                <path d="M272 290 L80 490"/>
                <path d="M232 220 L112 470"/>
            </g>
            <ellipse cx="256" cy="330" rx="150" ry="160" fill="none" stroke="#8a4a08" strokeWidth="12"/>
            <g fill="url(#bugideLeaf)" stroke="#1b5e20" strokeWidth="6">
                <path d="M256 210 C236 150 214 120 176 108 C196 140 200 168 190 196 C224 178 244 186 256 210 Z"/>
                <path d="M256 210 C276 148 300 118 342 110 C318 142 314 170 326 198 C292 180 270 188 256 210 Z"/>
                <path d="M256 206 C250 140 252 96 256 60 C260 96 262 140 256 206 Z"/>
                <path d="M256 208 C220 160 186 138 146 140 C178 162 196 182 204 204 C226 192 244 198 256 208 Z"/>
                <path d="M256 208 C292 160 326 138 366 140 C334 162 316 182 308 204 C284 192 266 198 256 208 Z"/>
            </g>
        </svg>
        <span
            style={{
                fontSize: '0.85rem',
                fontWeight: 400,
                whiteSpace: 'nowrap',
                letterSpacing: '0.02em',
                backgroundImage: 'linear-gradient(135deg, #f7c948 0%, #e8a020 40%, #5cb84a 100%)',
                WebkitBackgroundClip: 'text',
                backgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                color: 'transparent'
            }}
        >BugIDE</span>
    </span>
);

export default BugIDELogo;
