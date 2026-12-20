// A normal image resource, decoded and shared by the existing image manager.
// Shape, tint, opacity and motion remain ordinary emitter configuration.
const cloud=`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 128 128">
<defs><radialGradient id="p"><stop stop-color="white" stop-opacity=".8"/><stop offset=".45" stop-color="white" stop-opacity=".65"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient>
<filter id="w" x="-30%" y="-30%" width="160%" height="160%"><feTurbulence type="fractalNoise" baseFrequency=".045" numOctaves="3" seed="18" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="16" xChannelSelector="R" yChannelSelector="G"/><feGaussianBlur stdDeviation="1.2"/></filter></defs>
<g fill="url(#p)" filter="url(#w)"><ellipse cx="61" cy="64" rx="37" ry="39"/><ellipse cx="43" cy="56" rx="25" ry="31"/><ellipse cx="81" cy="47" rx="28" ry="25"/><ellipse cx="83" cy="79" rx="28" ry="27"/><ellipse cx="48" cy="84" rx="27" ry="24"/><ellipse cx="54" cy="35" rx="23" ry="21"/></g></svg>`;
export const SMOKE_TEXTURE=`data:image/svg+xml,${encodeURIComponent(cloud)}`;
