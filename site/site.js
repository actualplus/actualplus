'use strict';
var yearEl=document.getElementById('year');if(yearEl)yearEl.textContent=String(new Date().getFullYear());
var lightbox=document.getElementById('shot-lightbox'),lightboxImage=document.getElementById('shot-lightbox-image'),lightboxCaption=document.getElementById('shot-lightbox-caption'),lightboxTrigger=null;
function openLightbox(trigger){var shot=trigger.querySelector('img');if(!shot||!lightbox)return;lightboxTrigger=trigger;lightboxImage.src=shot.currentSrc||shot.src;lightboxImage.alt=shot.alt;lightboxCaption.textContent=shot.alt;lightbox.showModal()}
document.querySelectorAll('.zoomable-shot').forEach(function(trigger){trigger.addEventListener('click',function(){openLightbox(trigger)});trigger.addEventListener('keydown',function(event){if(event.key==='Enter'||event.key===' '){event.preventDefault();openLightbox(trigger)}})});
if(lightbox){lightbox.querySelector('.shot-lightbox__close').addEventListener('click',function(){lightbox.close()});lightbox.addEventListener('click',function(event){if(event.target===lightbox)lightbox.close()});lightbox.addEventListener('close',function(){if(lightboxTrigger)lightboxTrigger.focus()})}
