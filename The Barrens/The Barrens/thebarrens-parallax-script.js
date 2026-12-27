/* ==========================================================================
   Parallax Starter - Free HTML CSS Template

TemplateMo 612 Parallax Starter

https://templatemo.com/tm-612-parallax-starter

   ========================================================================== */

(function () {
    'use strict';

    // --- Elements ---
    var nav = document.getElementById('templatemo-nav');
    var navToggle = document.getElementById('navToggle');
    var navLinks = document.getElementById('navLinks');
    var navItems = document.querySelectorAll('.nav-links a');
    var sections = document.querySelectorAll('.parallax-section');
    var parallaxBgs = document.querySelectorAll('.parallax-bg, .hero-background-video');
    var revealElements = document.querySelectorAll('.section-content');
    var homeLinkSections = document.querySelectorAll('.home-link-section');
    var footerRevealElements = document.querySelectorAll('#templatemo-footer .footer-inner > *');
    var footer = document.getElementById('templatemo-footer');
    var heroVideo = document.querySelector('.hero-background-video');

    if (heroVideo) {
        heroVideo.defaultMuted = true;
        heroVideo.muted = true;
        heroVideo.playsInline = true;

        function startHeroVideo() {
            if (heroVideo.paused) {
                var playAttempt = heroVideo.play();
                if (playAttempt) {
                    playAttempt.catch(function () {});
                }
            }
        }

        heroVideo.addEventListener('canplay', startHeroVideo);
        window.addEventListener('pageshow', startHeroVideo);
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden) {
                startHeroVideo();
            }
        });
        document.addEventListener('touchstart', startHeroVideo, { passive: true, once: true });
        startHeroVideo();
    }

    if (footer) {
        var footerInner = footer.querySelector('.footer-inner');
        if (footerInner && !footerInner.querySelector('.footer-stay-wild')) {
            var svgNamespace = 'http://www.w3.org/2000/svg';
            var stayWildMark = document.createElementNS(svgNamespace, 'svg');
            var arcPath = document.createElementNS(svgNamespace, 'path');
            var arcText = document.createElementNS(svgNamespace, 'text');
            var arcTextPath = document.createElementNS(svgNamespace, 'textPath');
            var subtitle = document.createElementNS(svgNamespace, 'text');

            stayWildMark.setAttribute('class', 'footer-stay-wild');
            stayWildMark.setAttribute('viewBox', '0 0 220 80');
            stayWildMark.setAttribute('role', 'img');
            stayWildMark.setAttribute('aria-label', 'Stay Wild');
            arcPath.setAttribute('id', 'footerStayWildArc');
            arcPath.setAttribute('d', 'M 18 64 Q 110 8 202 64');
            arcPath.setAttribute('fill', 'none');
            arcTextPath.setAttribute('href', '#footerStayWildArc');
            arcTextPath.setAttribute('startOffset', '50%');
            arcTextPath.setAttribute('text-anchor', 'middle');
            arcTextPath.textContent = 'STAY WILD';
            subtitle.setAttribute('class', 'footer-stay-wild-subtitle');
            subtitle.setAttribute('x', '110');
            subtitle.setAttribute('y', '76.2');
            subtitle.setAttribute('text-anchor', 'middle');
            subtitle.textContent = 'MAINE BLUEBERRIES';

            arcText.appendChild(arcTextPath);
            stayWildMark.appendChild(arcPath);
            stayWildMark.appendChild(arcText);
            stayWildMark.appendChild(subtitle);
            footerInner.appendChild(stayWildMark);
        }
    }

    footerRevealElements = document.querySelectorAll('#templatemo-footer .footer-inner > *');

    // --- Detect mobile ---
    var isMobile = /Android|iPhone|iPad|iPod|webOS|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
                   || window.innerWidth <= 768;

    // =============================================
    // Smooth Parallax Engine
    // =============================================
    // How it works:
    // - Each .parallax-bg is 200% the height of the viewport
    //   and offset by -50% so there's plenty of image above
    //   and below to translate into.
    // - As the user scrolls, we calculate how far the section
    //   midpoint is from the viewport center (a value from -1 to +1).
    // - We multiply that by a large pixel range (half the viewport height)
    //   so the background shifts dramatically relative to the content.
    // - data-speed controls intensity: 0.5 = half viewport travel range.

    var ticking = false;

    function setRevealProgress(element, progress, distance) {
        var clampedProgress = Math.max(0, Math.min(1, progress));
        element.style.opacity = clampedProgress.toFixed(3);
        element.style.transform = 'translate3d(0,' + ((1 - clampedProgress) * distance).toFixed(1) + 'px,0)';
    }

    function updateHomePageTransitions() {
        var windowHeight = window.innerHeight;
        var revealDistance = windowHeight * (isMobile ? 0.18 : 0.45);
        var hero = document.querySelector('.hero-brand-section');
        var visionSection = document.querySelector('.home-link-vision');

        if (hero) {
            hero.style.setProperty('--scroll-cue-opacity', Math.max(0, 1 - (window.pageYOffset / 80)).toFixed(3));
        }

        if (visionSection) {
            var visionParallaxProgress = Math.max(0, Math.min(1, window.pageYOffset / (windowHeight * 0.35)));
            var visionParallaxDistance = isMobile ? 32 : 64;
            visionSection.style.setProperty('--vision-parallax-offset', (-visionParallaxProgress * visionParallaxDistance).toFixed(1) + 'px');
        }

        homeLinkSections.forEach(function (section) {
            var sectionTop = section.getBoundingClientRect().top;
            var card = section.querySelector('.home-link-card');
            var isVision = section.classList.contains('home-link-vision');
            var progress = (windowHeight - sectionTop) / revealDistance;
            var clampedProgress = Math.max(0, Math.min(1, progress));
            var scale = 0.985 + (clampedProgress * 0.015);
            var clip = (1 - clampedProgress) * 12;

            card.style.opacity = isVision ? '1' : clampedProgress.toFixed(3);
            card.style.transform = 'translate3d(0,' + ((1 - clampedProgress) * 140).toFixed(1) + 'px,0) scale(' + scale.toFixed(3) + ')';
            card.style.clipPath = 'inset(' + clip.toFixed(2) + '% 0 0)';

            setRevealProgress(section.querySelector('.home-link-number'), (clampedProgress - 0.12) / 0.38, 24);
            setRevealProgress(section.querySelector('h2'), (clampedProgress - 0.22) / 0.42, 24);
            setRevealProgress(section.querySelector('.home-link-action'), (clampedProgress - 0.34) / 0.46, 24);

            if (isVision) {
                section.querySelector('.home-link-number').style.opacity = '1';
                section.querySelector('h2').style.opacity = '1';
                section.querySelector('.home-link-action').style.opacity = '1';
            }
        });
    }

    function updateParallax() {
        updateHomePageTransitions();

        if (isMobile) {
            ticking = false;
            return;
        }

        var scrollTop = window.pageYOffset;
        var windowHeight = window.innerHeight;

        parallaxBgs.forEach(function (bg) {
            var section = bg.parentElement;
            var rect = section.getBoundingClientRect();

            // Skip sections far outside viewport
            if (rect.bottom < -300 || rect.top > windowHeight + 300) {
                return;
            }

            var speed = parseFloat(bg.getAttribute('data-speed')) || 0.5;

            // How far is the section center from the viewport center?
            // sectionCenterY: vertical center of the section in viewport coords
            var sectionCenterY = rect.top + rect.height / 2;
            var viewportCenterY = windowHeight / 2;

            // offset: negative when section center is above viewport center (scrolled past)
            //         positive when section center is below viewport center (not yet reached)
            var offset = sectionCenterY - viewportCenterY;

            // Normalize to a -1 to +1 range based on how far through the viewport
            // the section has traveled. Using windowHeight + section height as the
            // total travel distance ensures full range coverage.
            var totalTravel = windowHeight + rect.height;
            var normalized = offset / (totalTravel / 2); // -1 to +1

            // Clamp
            normalized = Math.max(-1, Math.min(1, normalized));

            // The maximum pixel displacement — large value for visible effect
            // speed=0.5 means the bg can travel up to 50% of the viewport height
            var maxShift = windowHeight * speed;

            // Apply translation — bg moves in the SAME direction as the offset
            // which means it moves SLOWER than the scroll (parallax lag)
            var translateY = normalized * maxShift;

            bg.style.transform = 'translate3d(0,' + translateY.toFixed(1) + 'px,0)';
        });

        ticking = false;
    }

    function onScroll() {
        if (!ticking) {
            window.requestAnimationFrame(updateParallax);
            ticking = true;
        }
    }

    window.addEventListener('scroll', onScroll, { passive: true });

    if (!isMobile) {
        updateParallax();
    } else {
        updateHomePageTransitions();
    }

    // Recalculate on resize
    window.addEventListener('resize', function () {
        isMobile = window.innerWidth <= 768;
        if (!isMobile) {
            updateParallax();
        } else {
            parallaxBgs.forEach(function (bg) {
                bg.style.transform = 'translate3d(0,0,0)';
            });
        }
    });

    var journalPost = document.querySelector('.blog-journal-post');

    if (journalPost) {
        var journalHeadings = Array.prototype.slice.call(journalPost.querySelectorAll('.blog-journal-body h2'));
        var journalActions = journalPost.querySelector('.blog-post-actions');
        var journalProgressTicking = false;

        function getDocumentTop(element) {
            return window.pageYOffset + element.getBoundingClientRect().top;
        }

        function updateJournalProgress() {
            var readingLine = window.pageYOffset + (window.innerHeight * 0.65);
            var articleEnd = journalActions ? getDocumentTop(journalActions) : getDocumentTop(journalPost) + journalPost.offsetHeight;

            journalHeadings.forEach(function (heading, index) {
                var sectionStart = getDocumentTop(heading);
                var nextHeading = journalHeadings[index + 1];
                var sectionEnd = nextHeading ? getDocumentTop(nextHeading) : articleEnd;
                var sectionLength = Math.max(1, sectionEnd - sectionStart);
                var progress = Math.max(0, Math.min(1, (readingLine - sectionStart) / sectionLength));

                heading.style.setProperty('--section-progress', (progress * 100).toFixed(1) + '%');
            });

            journalProgressTicking = false;
        }

        function requestJournalProgress() {
            if (!journalProgressTicking) {
                window.requestAnimationFrame(updateJournalProgress);
                journalProgressTicking = true;
            }
        }

        window.addEventListener('scroll', requestJournalProgress, { passive: true });
        window.addEventListener('resize', requestJournalProgress);
        requestJournalProgress();
    }

    document.querySelectorAll('.blog-issue-ticker').forEach(function (ticker) {
        var volumeText = ticker.querySelector('.blog-issue-ticker-volume');
        var whimsyText = ticker.querySelector('.blog-issue-ticker-whimsy');
        var defaultLabel = ticker.getAttribute('aria-label');
        var interactionStartedAt = 0;
        var interactionCount = 0;
        var lastInteractionAt = 0;
        var interactionTimer = 0;
        var idleTimer = 0;
        var whimsyLocked = false;
        var whimsyIndex = 0;
        var whimsyMessages = [
            'Bored much?',
            'GO SKATE!',
            'You’re making me dizzy',
            'Go Outside',
            'Go Outside. Seriously',
            'Please Touch Grass',
            'You Again???'
        ];

        function resetInteraction() {
            window.clearTimeout(interactionTimer);
            window.clearTimeout(idleTimer);
            interactionStartedAt = 0;
            interactionCount = 0;
            lastInteractionAt = 0;
        }

        function showWhimsy() {
            if (whimsyLocked) {
                return;
            }

            whimsyLocked = true;
            resetInteraction();
            ticker.classList.remove('is-showing-season', 'is-returning-volume', 'is-resetting-whimsy');
            ticker.classList.add('is-bored');
            ticker.setAttribute('aria-label', whimsyMessages[whimsyIndex]);
            if (whimsyText) {
                whimsyText.textContent = whimsyMessages[whimsyIndex];
                whimsyText.setAttribute('aria-hidden', 'false');
            }
            whimsyIndex = (whimsyIndex + 1) % whimsyMessages.length;

            window.setTimeout(function () {
                ticker.classList.remove('is-bored');
                ticker.classList.add('is-resetting-whimsy');
                ticker.setAttribute('aria-label', defaultLabel);
                if (whimsyText) {
                    whimsyText.setAttribute('aria-hidden', 'true');
                }
            }, 5000);
        }

        function trackInteraction() {
            var now = Date.now();

            window.clearTimeout(idleTimer);
            if (!interactionStartedAt || now - lastInteractionAt > 1400) {
                resetInteraction();
                interactionStartedAt = now;
                interactionTimer = window.setTimeout(function () {
                    if (interactionCount >= 4 && Date.now() - lastInteractionAt <= 1400) {
                        showWhimsy();
                    }
                }, 3000);
            }

            interactionCount += 1;
            lastInteractionAt = now;
        }

        function showSeason() {
            if (whimsyLocked) {
                return;
            }

            trackInteraction();
            ticker.classList.remove('is-returning-volume');
            ticker.classList.add('is-showing-season');
        }

        function showVolume() {
            if (!ticker.classList.contains('is-showing-season')) {
                return;
            }

            ticker.classList.remove('is-showing-season');
            ticker.classList.add('is-returning-volume');
        }

        ticker.addEventListener('mouseenter', showSeason);
        ticker.addEventListener('mouseleave', function () {
            if (whimsyLocked) {
                return;
            }

            idleTimer = window.setTimeout(resetInteraction, 1400);
            if (document.activeElement !== ticker) {
                showVolume();
            }
        });
        ticker.addEventListener('focus', showSeason);
        ticker.addEventListener('blur', showVolume);

        if (volumeText) {
            volumeText.addEventListener('animationend', function () {
                ticker.classList.remove('is-returning-volume');
                if (ticker.classList.contains('is-resetting-whimsy')) {
                    ticker.classList.remove('is-resetting-whimsy');
                    whimsyLocked = false;
                    resetInteraction();
                }
            });
        }
    });

    // --- Navigation Scroll Effect ---
    function handleNavScroll() {
        if (window.scrollY > 80) {
            nav.classList.add('scrolled');
        } else {
            nav.classList.remove('scrolled');
        }
    }

    window.addEventListener('scroll', handleNavScroll, { passive: true });
    handleNavScroll();

    // --- Mobile Toggle ---
    navToggle.addEventListener('click', function () {
        navToggle.classList.toggle('active');
        navLinks.classList.toggle('open');
    });

    navItems.forEach(function (link) {
        link.addEventListener('click', function () {
            navToggle.classList.remove('active');
            navLinks.classList.remove('open');
        });
    });

    // --- Active Link on Scroll ---
    function updateActiveLink() {
        var scrollPos = window.scrollY + window.innerHeight / 3;

        sections.forEach(function (section) {
            var top = section.offsetTop;
            var height = section.offsetHeight;
            var id = section.getAttribute('id');

            if (scrollPos >= top && scrollPos < top + height) {
                navItems.forEach(function (link) {
                    link.classList.remove('active');
                    if (link.getAttribute('href') === '#' + id) {
                        link.classList.add('active');
                    }
                });
            }
        });
    }

    window.addEventListener('scroll', updateActiveLink, { passive: true });
    updateActiveLink();

    // --- Scroll Reveal ---
    revealElements.forEach(function (el) {
        el.classList.add('reveal');
    });

    homeLinkSections.forEach(function (section) {
        section.classList.add('home-scroll-reveal');
    });

    footerRevealElements.forEach(function (el) {
        el.classList.add('reveal');
    });

    function checkReveal() {
        var windowHeight = window.innerHeight;
        var revealPoint = 120;

        revealElements.forEach(function (el) {
            var elementTop = el.getBoundingClientRect().top;
            if (elementTop < windowHeight - revealPoint) {
                el.classList.add('visible');
            }
        });

        footerRevealElements.forEach(function (el) {
            var elementTop = el.getBoundingClientRect().top;
            if (elementTop < windowHeight - 12) {
                el.classList.add('visible');
            }
        });
    }

    window.addEventListener('scroll', checkReveal, { passive: true });
    checkReveal();
    updateHomePageTransitions();

    // --- Before / After Image Slider ---
    var compareSliders = document.querySelectorAll('.image-slider-container');
    compareSliders.forEach(function (compareSlider) {
        var compareRange = compareSlider.querySelector('.slider-input');
        var beforeImage = compareSlider.querySelector('.image-before');
        var sliderDivider = compareSlider.querySelector('.slider-divider');

        if (!compareRange || !beforeImage || !sliderDivider) {
            return;
        }

        function updateCompareSlider(value) {
            var percent = Math.min(Math.max(Number(value) || 0, 0), 100);
            beforeImage.style.clipPath = 'inset(0 0 0 ' + percent + '%)';
            beforeImage.style.webkitClipPath = 'inset(0 0 0 ' + percent + '%)';
            sliderDivider.style.left = percent + '%';
            compareRange.value = String(percent);
        }

        function setFromPointer(event) {
            var rect = compareSlider.getBoundingClientRect();
            var x = (event.clientX || (event.touches && event.touches[0] && event.touches[0].clientX) || rect.left) - rect.left;
            var percent = ((x / rect.width) * 100);
            updateCompareSlider(percent);
        }

        compareRange.addEventListener('input', function (event) {
            updateCompareSlider(event.target.value);
        });

        compareSlider.addEventListener('pointerdown', function (event) {
            setFromPointer(event);
        });

        compareSlider.addEventListener('pointermove', function (event) {
            if (event.pressure > 0 || event.buttons === 1 || event.pointerType === 'touch') {
                setFromPointer(event);
            }
        });

        compareSlider.addEventListener('touchstart', function (event) {
            setFromPointer(event.touches[0]);
        }, { passive: true });

        compareSlider.addEventListener('touchmove', function (event) {
            event.preventDefault();
            setFromPointer(event.touches[0]);
        }, { passive: false });

        updateCompareSlider(compareRange.value);
    });

    // --- Vision Intro Note Toggle ---
    var visionToggle = document.querySelector('.vision-intro-toggle');
    if (visionToggle) {
        var visionAnswer = visionToggle.nextElementSibling;

        if (visionAnswer && visionAnswer.classList.contains('vision-note-answer')) {
            visionAnswer.style.maxHeight = '0px';
            visionAnswer.style.opacity = '0';
        }

        visionToggle.addEventListener('click', function () {
            var isOpen = visionToggle.getAttribute('aria-expanded') === 'true';

            if (visionAnswer && visionAnswer.classList.contains('vision-note-answer')) {
                if (!isOpen) {
                    visionToggle.setAttribute('aria-expanded', 'true');
                    visionAnswer.style.maxHeight = visionAnswer.scrollHeight + 'px';
                    visionAnswer.style.opacity = '1';
                } else {
                    visionToggle.setAttribute('aria-expanded', 'false');
                    visionAnswer.style.maxHeight = '0px';
                    visionAnswer.style.opacity = '0';
                }
            }
        });
    }

    // --- Agritourism Notice Reveal ---
    var detailNotice = document.querySelector('.detail-notice');
    if (detailNotice) {
        var detailNoticeSummary = detailNotice.querySelector('summary');
        var detailNoticeReveal = detailNotice.querySelector('.detail-notice-reveal');
        var detailNoticeAnimation = null;
        var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

        if (detailNoticeSummary && detailNoticeReveal) {
            detailNoticeSummary.addEventListener('click', function (event) {
                event.preventDefault();

                if (detailNoticeAnimation) {
                    detailNoticeAnimation.cancel();
                    detailNoticeAnimation = null;
                }

                if (reduceMotion.matches) {
                    detailNotice.open = !detailNotice.open;
                    return;
                }

                if (!detailNotice.open) {
                    detailNotice.open = true;
                    detailNoticeAnimation = detailNoticeReveal.animate([
                        { height: '0px', opacity: 0, transform: 'translateY(-12px)' },
                        { height: detailNoticeReveal.scrollHeight + 'px', opacity: 1, transform: 'translateY(0)' }
                    ], {
                        duration: 420,
                        easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
                    });
                } else {
                    detailNoticeAnimation = detailNoticeReveal.animate([
                        { height: detailNoticeReveal.offsetHeight + 'px', opacity: 1, transform: 'translateY(0)' },
                        { height: '0px', opacity: 0, transform: 'translateY(-12px)' }
                    ], {
                        duration: 300,
                        easing: 'cubic-bezier(0.4, 0, 0.2, 1)'
                    });
                    detailNoticeAnimation.addEventListener('finish', function () {
                        detailNotice.open = false;
                    }, { once: true });
                }

                detailNoticeAnimation.addEventListener('finish', function () {
                    detailNoticeAnimation = null;
                }, { once: true });
            });
        }
    }

    // --- FAQ Accordion ---
    var faqQuestions = document.querySelectorAll('.faq-question');
    faqQuestions.forEach(function (question) {
        var answer = question.nextElementSibling;

        if (answer && answer.classList.contains('faq-answer')) {
            answer.style.maxHeight = '0px';
            answer.style.opacity = '0';
        }

        question.addEventListener('click', function () {
            var isOpen = question.getAttribute('aria-expanded') === 'true';

            faqQuestions.forEach(function (item) {
                item.setAttribute('aria-expanded', 'false');

                var itemAnswer = item.nextElementSibling;
                if (itemAnswer && itemAnswer.classList.contains('faq-answer')) {
                    itemAnswer.style.maxHeight = '0px';
                    itemAnswer.style.opacity = '0';
                }
            });

            if (!isOpen) {
                question.setAttribute('aria-expanded', 'true');
                if (answer && answer.classList.contains('faq-answer')) {
                    answer.style.maxHeight = answer.scrollHeight + 'px';
                    answer.style.opacity = '1';
                }
            } else if (answer && answer.classList.contains('faq-answer')) {
                answer.style.maxHeight = '0px';
                answer.style.opacity = '0';
            }
        });
    });

    // --- Contact Form ---
    var contactForm = document.getElementById('contactForm');
    if (contactForm) {
        var contactApi = contactForm.getAttribute('data-contact-api') || '';
        var contactSubmissionId = '';
        var contactSubmitBtn = contactForm.querySelector('button[type="submit"]');
        var contactSubmitLabel = contactSubmitBtn ? contactSubmitBtn.textContent : '';
        var contactFormError = document.getElementById('contactFormError');
        var contactSentPopup = document.getElementById('contactSentPopup');
        var contactSentName = document.getElementById('contactSentName');
        var contactSentCloseButtons = [
            document.getElementById('contactSentClose'),
            document.getElementById('contactSentDone')
        ];

        var showContactSent = function (name) {
            if (!contactSentPopup) {
                return;
            }
            if (contactSentName) {
                contactSentName.textContent = name ? name.split(' ')[0] : 'friend';
            }
            contactSentPopup.hidden = false;
            requestAnimationFrame(function () {
                requestAnimationFrame(function () {
                    contactSentPopup.classList.add('is-visible');
                });
            });
        };

        var hideContactSent = function () {
            if (!contactSentPopup) {
                return;
            }
            contactSentPopup.classList.remove('is-visible');
            setTimeout(function () {
                contactSentPopup.hidden = true;
            }, 300);
        };

        contactSentCloseButtons.forEach(function (button) {
            if (button) {
                button.addEventListener('click', hideContactSent);
            }
        });

        if (contactSentPopup) {
            contactSentPopup.addEventListener('click', function (e) {
                if (e.target === contactSentPopup) {
                    hideContactSent();
                }
            });
            document.addEventListener('keydown', function (e) {
                if (e.key === 'Escape' && !contactSentPopup.hidden) {
                    hideContactSent();
                }
            });
        }

        contactForm.addEventListener('submit', function (e) {
            e.preventDefault();

            var nameField = document.getElementById('contact-name');
            var emailField = document.getElementById('contact-email');
            var messageField = document.getElementById('contact-message');
            var websiteField = document.getElementById('contact-website');
            var turnstileField = contactForm.querySelector(
                'input[name="cf-turnstile-response"]'
            );

            var payload = {
                name: nameField ? nameField.value.trim() : '',
                email: emailField ? emailField.value.trim() : '',
                message: messageField ? messageField.value.trim() : '',
                turnstile_token: turnstileField ? turnstileField.value : '',
                website_url: websiteField ? websiteField.value : '',
                submission_id: contactSubmissionId
            };

            if (contactFormError) {
                contactFormError.hidden = true;
            }
            if (!contactApi || !payload.turnstile_token || !window.crypto.randomUUID) {
                if (contactFormError) {
                    contactFormError.hidden = false;
                }
                return;
            }
            if (!contactSubmissionId) {
                contactSubmissionId = window.crypto.randomUUID();
                payload.submission_id = contactSubmissionId;
            }
            if (contactSubmitBtn) {
                contactSubmitBtn.disabled = true;
                contactSubmitBtn.textContent = 'SENDING...';
            }

            fetch(contactApi, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json'
                },
                body: JSON.stringify(payload)
            })
                .then(function (response) {
                    return response.json().catch(function () {
                        return {};
                    }).then(function (result) {
                        if (!response.ok || result.success !== true) {
                            throw new Error('Contact delivery failed.');
                        }
                    });
                })
                .then(function () {
                    contactForm.reset();
                    contactSubmissionId = '';
                    if (window.turnstile) {
                        window.turnstile.reset();
                    }
                    showContactSent(payload.name);
                })
                .catch(function () {
                    if (contactFormError) {
                        contactFormError.hidden = false;
                    }
                    if (window.turnstile) {
                        window.turnstile.reset();
                    }
                })
                .finally(function () {
                    if (contactSubmitBtn) {
                        contactSubmitBtn.disabled = false;
                        contactSubmitBtn.textContent = contactSubmitLabel;
                    }
                });
        });
    }

    // --- Private Pass presale counter ---
    var presaleCounters = document.querySelectorAll('[data-presale-counter]');

    function renderPresaleCounters(data) {
        var limit = data && Number(data.privatePresaleLimit);
        var claimed = data && Number(data.privatePresaleClaimed);
        var isValid = Number.isInteger(limit) && limit > 0
            && Number.isInteger(claimed) && claimed >= 0;
        var reduceMotion = window.matchMedia
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        presaleCounters.forEach(function (counter) {
            window.clearInterval(counter.presaleTimer);
            counter.hidden = !isValid;
            if (!isValid) {
                return;
            }
            var remaining = limit - Math.min(claimed, limit);
            counter.classList.toggle('is-sold-out', remaining === 0);
            counter.setAttribute('role', 'img');
            counter.setAttribute('aria-label', remaining + ' of ' + limit + ' Barrens Private Passes left');
            counter.textContent = '';

            var top = document.createElement('span');
            top.className = 'presale-counter-top';
            top.setAttribute('aria-hidden', 'true');
            var brand = document.createElement('span');
            brand.className = 'presale-counter-label';
            brand.textContent = 'Barrens';
            var number = document.createElement('span');
            number.className = 'presale-counter-number';
            number.textContent = String(limit);
            top.append(brand, number);

            var caption = document.createElement('span');
            caption.className = 'presale-counter-label';
            caption.setAttribute('aria-hidden', 'true');
            caption.textContent = 'Private Passes Left';
            counter.append(top, caption);

            function countDown() {
                var shown = limit;
                var steps = limit - remaining;
                if (reduceMotion || steps === 0) {
                    number.textContent = String(remaining);
                    return;
                }
                counter.presaleTimer = window.setInterval(function () {
                    shown -= 1;
                    number.textContent = String(shown);
                    if (shown <= remaining) {
                        window.clearInterval(counter.presaleTimer);
                    }
                }, Math.min(110, 1600 / steps));
            }

            if (!reduceMotion && 'IntersectionObserver' in window) {
                var observer = new IntersectionObserver(function (entries) {
                    if (entries[0].isIntersecting) {
                        observer.disconnect();
                        countDown();
                    }
                }, { threshold: 0.6 });
                observer.observe(counter);
            } else {
                countDown();
            }
        });
    }

    var isLocalPreviewHost = window.location.hostname === 'localhost'
        || window.location.hostname === '127.0.0.1';
    if (presaleCounters.length && !document.getElementById('upickBookingForm')) {
        if (window.THE_BARRENS_LOCAL_PREVIEW && isLocalPreviewHost) {
            renderPresaleCounters({ privatePresaleLimit: 20, privatePresaleClaimed: 1 });
        } else if (window.THE_BARRENS_RESERVATION_API) {
            fetch(window.THE_BARRENS_RESERVATION_API, { headers: { Accept: 'application/json' } })
                .then(function (response) {
                    return response.ok ? response.json() : null;
                })
                .then(renderPresaleCounters)
                .catch(function () {});
        }
    }

    // --- U Pick reservations ---
    var bookingForm = document.getElementById('upickBookingForm');
    if (bookingForm) {
        var bookingState = {
            type: 'standard',
            day: null,
            time: null,
            slotId: null,
            adults: 1,
            children: 0,
            vehicleType: null,
            slots: [],
            privateBookedWaves: [],
            standardBookedWaves: [],
            privatePresaleExpiresAt: null,
            availabilityLoaded: false,
            submitting: false,
            completed: false
        };
        var validationAttempted = false;
        var reservationApi = window.THE_BARRENS_RESERVATION_API || '';
        var waitlistApi = window.THE_BARRENS_WAITLIST_API || '';
        var squareConfig = window.THE_BARRENS_SQUARE || {};
        var turnstileConfig = window.THE_BARRENS_TURNSTILE || {};
        var formRenderedAt = Date.now();
        var inviteToken = new URLSearchParams(window.location.search).get('invite') || '';
        var squarePayments = null;
        var squareCard = null;
        var squareCardFieldValidity = {
            cardNumber: false,
            expirationDate: false,
            cvv: false,
            postalCode: false
        };
        var squareInitialization = null;
        var squareSdkInitialization = null;
        var turnstileInitialization = null;
        var turnstileWidgetId = null;
        var turnstileToken = '';
        var activeWaitlist = null;
        var calendarDays = document.getElementById('bookingCalendarDays');
        var availabilityMessage = document.getElementById('bookingAvailabilityMessage');
        var availabilityRetry = document.getElementById('bookingAvailabilityRetry');
        var timeFieldset = bookingForm.querySelector('.booking-times-fieldset');
        var timeGrid = document.getElementById('bookingTimeGrid');
        var timePrompt = document.getElementById('bookingTimePrompt');
        var experienceLegend = document.getElementById('bookingExperienceLegend');
        var experienceButtons = bookingForm.querySelectorAll('[data-booking-type]');
        var privateExperiencePrice = bookingForm.querySelector('[data-booking-type="private"] strong');
        var vehicleButtons = bookingForm.querySelectorAll('[data-booking-vehicle]');
        var vehicleNote = document.getElementById('bookingVehicleNote');
        var vehicleGroup = document.getElementById('bookingVehicleGroup');
        var counterButtons = bookingForm.querySelectorAll('[data-counter]');
        var guestLimitNote = document.getElementById('bookingGuestLimit');
        var adultsOutput = document.getElementById('bookingAdults');
        var childrenOutput = document.getElementById('bookingChildren');
        var adultRate = document.getElementById('bookingAdultRate');
        var reviewReservation = document.getElementById('bookingReviewReservation');
        var reviewArrivalSummary = document.getElementById('bookingReviewArrivalSummary');
        var reviewExperience = document.getElementById('bookingReviewExperience');
        var reviewDate = document.getElementById('bookingReviewDate');
        var reviewTime = document.getElementById('bookingReviewTime');
        var reviewParty = document.getElementById('bookingReviewParty');
        var reviewTotal = document.getElementById('bookingReviewTotal');
        var previewSubmit = document.getElementById('bookingPreviewSubmit');
        var privateTerms = document.getElementById('bookingPrivateTerms');
        var privateTermsCheck = document.getElementById('bookingPrivateTermsCheck');
        var privateTermsMessage = document.getElementById('bookingPrivateTermsMessage');
        var previewMessage = document.getElementById('bookingPreviewMessage');
        var customerName = document.getElementById('bookingName');
        var customerNameMessage = document.getElementById('bookingNameMessage');
        var customerEmail = document.getElementById('bookingEmail');
        var customerEmailMessage = document.getElementById('bookingEmailMessage');
        var customerEmailConfirm = document.getElementById('bookingEmailConfirm');
        var customerEmailConfirmMessage = document.getElementById('bookingEmailConfirmMessage');
        function emailsMatch() {
            return customerEmail.value.trim().toLowerCase() === customerEmailConfirm.value.trim().toLowerCase();
        }
        var contactPostalCode = document.getElementById('bookingContactPostalCode');
        var contactPostalCodeMessage = document.getElementById('bookingContactPostalCodeMessage');
        var cardholderName = document.getElementById('bookingCardholderName');
        var cardholderNameMessage = document.getElementById('bookingCardholderNameMessage');
        var websiteHoneypot = document.getElementById('bookingWebsite');
        var paymentContainer = document.getElementById('bookingCardContainer');
        var turnstileContainer = document.getElementById('bookingTurnstile');
        var paymentTotal = document.getElementById('bookingPaymentTotal');
        var paymentMessage = document.getElementById('bookingPaymentMessage');
        var paymentRetry = document.getElementById('bookingPaymentRetry');
        var bookingConfirmation = document.getElementById('bookingConfirmation');
        var confirmationTitle = document.getElementById('bookingConfirmationTitle');
        var confirmationId = document.getElementById('bookingConfirmationId');
        var confirmationExperience = document.getElementById('bookingConfirmationExperience');
        var confirmationDate = document.getElementById('bookingConfirmationDate');
        var confirmationTime = document.getElementById('bookingConfirmationTime');
        var confirmationParty = document.getElementById('bookingConfirmationParty');
        var confirmationTotal = document.getElementById('bookingConfirmationTotal');
        var confirmationEmail = document.getElementById('bookingConfirmationEmail');
        var confirmationLocation = document.getElementById('bookingConfirmationLocation');
        var confirmationCalendar = document.getElementById('bookingConfirmationCalendar');
        var confirmationDirections = document.getElementById('bookingConfirmationDirections');
        var confirmationReceipt = document.getElementById('bookingConfirmationReceipt');
        var squareCardStyle = {
            '.input-container': {
                borderColor: '#746f66',
                borderRadius: '0px'
            },
            '.input-container.is-focus': {
                borderColor: '#1d261f',
                borderWidth: '2px'
            },
            '.input-container.is-error': {
                borderColor: '#8b3028'
            },
            input: {
                color: '#1d261f',
                fontSize: '16px'
            },
            'input::placeholder': {
                color: '#746f66'
            },
            'input.is-error': {
                color: '#8b3028'
            },
            '.message-text': {
                color: '#746f66'
            },
            '.message-icon': {
                color: '#746f66'
            },
            '.message-text.is-error': {
                color: '#8b3028'
            },
            '.message-icon.is-error': {
                color: '#8b3028'
            },
            '@media screen and (max-width: 600px)': {
                input: {
                    fontSize: '16px'
                }
            }
        };
        function pluralize(count, singular, plural) {
            return count + ' ' + (count === 1 ? singular : plural);
        }

        function formatBookingDate(dateValue) {
            return new Date(dateValue).toLocaleDateString('en-US', {
                weekday: 'long',
                month: 'long',
                day: 'numeric',
                timeZone: 'America/New_York'
            });
        }

        function getSlotDay(slot) {
            return new Intl.DateTimeFormat('en-CA', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                timeZone: 'America/New_York'
            }).format(new Date(slot.starts_at));
        }

        function formatBookingTime(dateValue) {
            return new Date(dateValue).toLocaleTimeString('en-US', {
                hour: 'numeric',
                minute: '2-digit',
                timeZone: 'America/New_York'
            });
        }

        function formatWaveTime(dateValue) {
            return new Date(dateValue).toLocaleTimeString('en-US', {
                hour: 'numeric',
                timeZone: 'America/New_York'
            });
        }

        function formatWaveTimeValue(dateValue) {
            var parts = new Intl.DateTimeFormat('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                hourCycle: 'h23',
                timeZone: 'America/New_York'
            }).formatToParts(new Date(dateValue));
            var values = {};
            parts.forEach(function (part) {
                values[part.type] = part.value;
            });
            return values.hour + ':' + values.minute;
        }

        function loadExternalScript(source) {
            return new Promise(function (resolve, reject) {
                var existing = document.querySelector('script[src="' + source + '"]');
                if (existing) {
                    if (existing.dataset.loaded === 'true') {
                        resolve();
                    } else {
                        existing.addEventListener('load', resolve, { once: true });
                        existing.addEventListener('error', reject, { once: true });
                    }
                    return;
                }
                var script = document.createElement('script');
                script.src = source;
                script.async = true;
                script.addEventListener('load', function () {
                    script.dataset.loaded = 'true';
                    resolve();
                }, { once: true });
                script.addEventListener('error', reject, { once: true });
                document.head.appendChild(script);
            });
        }

        function loadSquareSdk() {
            if (window.Square) {
                return Promise.resolve();
            }
            if (!squareSdkInitialization) {
                squareSdkInitialization = loadExternalScript(squareConfig.sdkUrl)
                    .catch(function (error) {
                        squareSdkInitialization = null;
                        throw error;
                    });
            }
            return squareSdkInitialization;
        }

        function initializeTurnstile() {
            if (turnstileToken || turnstileWidgetId !== null) {
                return Promise.resolve();
            }
            if (turnstileInitialization) {
                return turnstileInitialization;
            }
            if (!turnstileConfig.siteKey) {
                paymentMessage.textContent = 'Secure bot verification is not configured yet.';
                paymentMessage.classList.add('is-error');
                updateBookingReview();
                return Promise.resolve();
            }
            turnstileInitialization = loadExternalScript(
                'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
            ).then(function () {
                turnstileWidgetId = window.turnstile.render(turnstileContainer, {
                    sitekey: turnstileConfig.siteKey,
                    action: 'reservation_hold',
                    callback: function (token) {
                        turnstileToken = token;
                        updateBookingReview();
                    },
                    'expired-callback': function () {
                        turnstileToken = '';
                        updateBookingReview();
                    },
                    'error-callback': function () {
                        turnstileToken = '';
                        paymentMessage.textContent = 'Bot verification could not be loaded.';
                        paymentMessage.classList.add('is-error');
                        updateBookingReview();
                    }
                });
            }).catch(function (error) {
                turnstileInitialization = null;
                paymentMessage.textContent = 'Bot verification could not be loaded.';
                paymentMessage.classList.add('is-error');
                console.error('Turnstile failed to load', error);
            });
            return turnstileInitialization;
        }

        function squareConfigurationIsSafe() {
            var environment = squareConfig.environment;
            var sandboxApplication = typeof squareConfig.applicationId === 'string'
                && squareConfig.applicationId.indexOf('sandbox-') === 0;
            var sandboxSdk = typeof squareConfig.sdkUrl === 'string'
                && squareConfig.sdkUrl.indexOf('https://sandbox.web.squarecdn.com/') === 0;
            var productionHostname = window.location.hostname === 'thebarrensmaine.com'
                || window.location.hostname === 'www.thebarrensmaine.com';

            if (environment !== 'sandbox' && environment !== 'production') {
                return false;
            }
            if (environment === 'sandbox' && (!sandboxApplication || !sandboxSdk)) {
                return false;
            }
            if (environment === 'production' && (sandboxApplication || sandboxSdk)) {
                return false;
            }
            return !(productionHostname && environment !== 'production');
        }

        function initializeSquarePayment() {
            if (!bookingState.slotId) {
                return Promise.resolve(null);
            }
            if (squareCard) {
                return Promise.resolve(squareCard);
            }
            if (squareInitialization) {
                return squareInitialization;
            }
            if (!squareConfig.applicationId || !squareConfig.locationId || !squareConfig.sdkUrl
                || !squareConfig.holdApi || !squareConfig.paymentApi || !squareConfig.statusApi
                || !squareConfigurationIsSafe()) {
                paymentMessage.textContent = 'Online card payment is not configured yet.';
                paymentMessage.classList.add('is-error');
                paymentMessage.setAttribute('role', 'alert');
                updateBookingReview();
                return Promise.resolve(null);
            }
            paymentMessage.textContent = 'Loading secure payment fields...';
            paymentMessage.classList.remove('is-error');
            paymentMessage.setAttribute('role', 'status');
            paymentRetry.hidden = true;
            paymentContainer.classList.remove('is-unavailable');
            paymentContainer.classList.remove('is-ready');
            // Square.payments() throws synchronously outside a secure context, so
            // start inside a promise to route every failure through the catch below.
            squareInitialization = loadSquareSdk().then(function () {
                squarePayments = window.Square.payments(
                    squareConfig.applicationId,
                    squareConfig.locationId
                );
                return squarePayments.card({ style: squareCardStyle });
            }).then(function (card) {
                squareCard = card;
                [
                    'cardBrandChanged',
                    'errorClassAdded',
                    'errorClassRemoved',
                    'focusClassAdded',
                    'focusClassRemoved',
                    'postalCodeChanged'
                ].forEach(function (eventName) {
                    squareCard.addEventListener(eventName, function (event) {
                        var detail = event && event.detail;
                        if (detail && detail.field && detail.currentState) {
                            squareCardFieldValidity[detail.field] =
                                Boolean(detail.currentState.isCompletelyValid);
                            updateBookingReview();
                        }
                    });
                });
                return squareCard.attach('#bookingCardContainer');
            }).then(function () {
                if (turnstileConfig.siteKey) {
                    paymentMessage.textContent = '';
                    paymentMessage.classList.remove('is-error');
                    paymentMessage.setAttribute('role', 'status');
                } else {
                    paymentMessage.textContent = 'Secure bot verification is not configured yet.';
                    paymentMessage.classList.add('is-error');
                    paymentMessage.setAttribute('role', 'alert');
                }

                paymentContainer.classList.add('is-ready');
                paymentRetry.hidden = true;
                updateBookingReview();
                return squareCard;
            }).catch(function (error) {
                squareInitialization = null;
                squareCard = null;
                paymentContainer.replaceChildren();
                paymentContainer.classList.remove('is-ready');
                paymentContainer.classList.add('is-unavailable');
                paymentMessage.textContent = 'Secure payment fields could not be loaded. Please try again.';
                paymentMessage.classList.add('is-error');
                paymentMessage.setAttribute('role', 'alert');
                paymentRetry.hidden = false;
                console.error('Square payment form failed to load', error);
                updateBookingReview();
                return null;
            });

            return squareInitialization;
        }

        function getGuestLimit() {
            if (bookingState.type === 'private') {
                return 8;
            }
            return bookingState.vehicleType === 'car' ? 5 : 8;
        }

        function needsVehicle() {
            return bookingState.type !== 'private';
        }

        // Trim children first, then adults, so the party always fits the current cap.
        function clampParty() {
            var limit = getGuestLimit();
            if (bookingState.type === 'private' && bookingState.adults > 5) {
                bookingState.adults = 5;
            }
            var excess = bookingState.adults + bookingState.children - limit;
            if (excess > 0) {
                var fromChildren = Math.min(excess, bookingState.children);
                bookingState.children -= fromChildren;
                excess -= fromChildren;
            }
            if (excess > 0) {
                bookingState.adults = Math.max(1, bookingState.adults - excess);
            }
        }

        function getTierType() {
            if (bookingState.type === 'standard') {
                return 'standard';
            }
            var presaleIsOpen = bookingState.privatePresaleExpiresAt
                && new Date(bookingState.privatePresaleExpiresAt).getTime() > Date.now();
            return inviteToken && presaleIsOpen
                ? 'private_presale'
                : 'private_standard';
        }

        function parseBookingTime(timeValue) {
            var match = /^(\d{1,2}):(\d{2})\s+(AM|PM)$/.exec(timeValue || '');
            if (!match) {
                return null;
            }
            var hour = Number(match[1]) % 12;
            if (match[3] === 'PM') {
                hour += 12;
            }
            return { hour: hour, minute: Number(match[2]) };
        }

        function formatConfirmationWindow(timeValue) {
            var parsed = parseBookingTime(timeValue);
            if (!parsed) {
                return timeValue;
            }
            var endMinutes = parsed.hour * 60 + parsed.minute + 120;
            var endHour = Math.floor(endMinutes / 60) % 24;
            var endMinute = endMinutes % 60;
            var endPeriod = endHour >= 12 ? 'PM' : 'AM';
            var endDisplayHour = endHour % 12 || 12;
            return timeValue + '–' + endDisplayHour + ':'
                + String(endMinute).padStart(2, '0') + ' ' + endPeriod;
        }

        function getCalendarTimestamp(dayValue, timeValue, additionalMinutes) {
            var parsed = parseBookingTime(timeValue);
            var dayParts = (dayValue || '').split('-').map(Number);
            if (!parsed || dayParts.length !== 3) {
                return '';
            }
            var value = new Date(Date.UTC(
                dayParts[0],
                dayParts[1] - 1,
                dayParts[2],
                parsed.hour,
                parsed.minute + additionalMinutes
            ));
            return value.getUTCFullYear()
                + String(value.getUTCMonth() + 1).padStart(2, '0')
                + String(value.getUTCDate()).padStart(2, '0')
                + 'T'
                + String(value.getUTCHours()).padStart(2, '0')
                + String(value.getUTCMinutes()).padStart(2, '0')
                + '00';
        }

        function showBookingConfirmation(data) {
            if (!bookingConfirmation) {
                return;
            }

            confirmationId.textContent = data.reservation_id;
            confirmationTitle.textContent = data.status === 'confirmed'
                ? 'Your field window is reserved.'
                : 'Payment received. Confirmation is processing.';
            confirmationExperience.textContent = reviewExperience.textContent;
            var confirmationPolicy = document.getElementById('bookingConfirmationPolicy');
            if (confirmationPolicy) {
                confirmationPolicy.textContent = needsVehicle() === false
                    ? 'Private Barrens Pass: final sale. Free transfers up to 24 hours before your reservation, and a refund if another guest claims a spot you offer to the waitlist. Weather closures qualify for a refund or reschedule.'
                    : 'Barrens Field Pass: refundable more than 72 hours before arrival. Weather closures qualify for a refund or reschedule.';
            }
            confirmationDate.textContent = reviewDate.textContent;
            confirmationTime.textContent = formatConfirmationWindow(reviewTime.textContent);
            confirmationParty.textContent = reviewParty.textContent;
            confirmationTotal.textContent = reviewTotal.textContent;
            confirmationEmail.textContent = customerEmail.value.trim();
            confirmationLocation.textContent = data.arrival_address || 'Arrival directions pending';

            var calendarStart = getCalendarTimestamp(bookingState.day, bookingState.time, 0);
            var calendarEnd = getCalendarTimestamp(bookingState.day, bookingState.time, 120);
            if (calendarStart && calendarEnd) {
                var calendarParameters = new URLSearchParams({
                    action: 'TEMPLATE',
                    text: 'The Barrens U-Pick Reservation',
                    dates: calendarStart + '/' + calendarEnd,
                    ctz: 'America/New_York',
                    details: 'Reservation ' + data.reservation_id
                        + '. Arrive at your selected time. Late arrival does not extend the field window.',
                    location: data.arrival_address || 'Stockton Springs, Maine'
                });
                confirmationCalendar.href = 'https://calendar.google.com/calendar/render?'
                    + calendarParameters.toString();
            }

            if (data.arrival_address) {
                confirmationDirections.href = 'https://www.google.com/maps/search/?api=1&query='
                    + encodeURIComponent(data.arrival_address);
                confirmationDirections.hidden = false;
            } else {
                confirmationDirections.hidden = true;
            }

            if (data.receipt_url) {
                confirmationReceipt.href = data.receipt_url;
                confirmationReceipt.hidden = false;
            } else {
                confirmationReceipt.hidden = true;
            }

            bookingForm.hidden = true;
            bookingConfirmation.hidden = false;
            bookingConfirmation.focus();
            bookingConfirmation.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }

        function waitForReservationConfirmation(paymentResult, attempt) {
            if (paymentResult.status === 'confirmed' || attempt >= 36) {
                return Promise.resolve(paymentResult);
            }
            return new Promise(function (resolve) {
                setTimeout(resolve, 5000);
            }).then(function () {
                return fetch(
                    squareConfig.statusApi + '?id=' + encodeURIComponent(paymentResult.reservation_id),
                    { headers: { Accept: 'application/json' } }
                );
            }).then(function (response) {
                if (!response.ok) {
                    return paymentResult;
                }
                return response.json().then(function (statusResult) {
                    if (statusResult.status === 'confirmed') {
                        return {
                            reservation_id: paymentResult.reservation_id,
                            receipt_url: statusResult.receipt_url || paymentResult.receipt_url,
                            pass_number: statusResult.pass_number,
                            status: 'confirmed'
                        };
                    }
                    if (['cancelled', 'expired', 'payment_issue'].indexOf(statusResult.status) !== -1) {
                        throw new Error('Payment could not be confirmed. Please contact us before retrying.');
                    }
                    return waitForReservationConfirmation(paymentResult, attempt + 1);
                });
            });
        }

        function isBookingReady(skipCardState) {
            return Boolean(bookingState.slotId
                && (!needsVehicle() || bookingState.vehicleType)
                && customerName.value.trim() && customerEmail.validity.valid
                && customerEmailConfirm.value.trim() && emailsMatch()
                && contactPostalCode.validity.valid
                && cardholderName.value.trim() && cardholderName.validity.valid
                && squareCard && squarePayments
                && (skipCardState || (squareCardFieldValidity.cardNumber
                && squareCardFieldValidity.expirationDate
                && squareCardFieldValidity.cvv
                && squareCardFieldValidity.postalCode))
                && turnstileToken
                && (bookingState.type !== 'private' || privateTermsCheck.checked))
                && !bookingState.completed
                && bookingState.adults + bookingState.children <= getGuestLimit();
        }

        function updateCounterButtons() {
            var totalGuests = bookingState.adults + bookingState.children;
            var guestLimit = getGuestLimit();

            counterButtons.forEach(function (button) {
                var counter = button.getAttribute('data-counter');
                var direction = button.getAttribute('data-direction');
                var count = bookingState[counter];
                button.disabled = (direction === 'decrease' && count <= (counter === 'adults' ? 1 : 0))
                    || (direction === 'increase' && totalGuests >= guestLimit)
                    || (direction === 'increase' && counter === 'adults'
                        && bookingState.type === 'private' && bookingState.adults >= 5);
            });
        }

        function formatPassSuffix(number) {
            return number ? ' ' + String(number).padStart(2, '0') + '/20' : '';
        }

        function updateBookingReview() {
            var partyParts = [pluralize(bookingState.adults, 'adult', 'adults')];
            var totalGuests = bookingState.adults + bookingState.children;
            var guestLimit = getGuestLimit();
            var isOverLimit = totalGuests > guestLimit;
            var reservationNameParts = customerName.value.trim().split(/\s+/).filter(Boolean);
            var reservationLastName = reservationNameParts.length
                ? reservationNameParts[reservationNameParts.length - 1]
                : '';

            if (experienceLegend) {
                experienceLegend.textContent = bookingState.type === 'private'
                    ? '01 / BOOK YOUR PRIVATE FIELD ACCESS'
                    : '01 / BOOK YOUR FIELD ACCESS';
            }
            if (vehicleNote) {
                vehicleNote.textContent = bookingState.type === 'private'
                    ? 'Private Passes include up to four passenger vehicles. Just let us know your party size below.'
                    : 'One passenger vehicle per reservation. Select your vehicle type and party size below.';
            }
            if (vehicleGroup) vehicleGroup.hidden = !needsVehicle();

            vehicleButtons.forEach(function (button) {
                var vehicleLimit = bookingState.type === 'private'
                    ? 8
                    : Number(button.getAttribute('data-standard-limit'));
                button.querySelector('span').textContent = 'Up to ' + vehicleLimit + ' guests';
            });

            if (bookingState.children > 0) {
                partyParts.push(pluralize(bookingState.children, 'child', 'children'));
            }

            if (bookingState.type === 'private') {
                guestLimitNote.textContent = 'The Barrens Private Pass allows up to five adults, plus children under 13, for eight guests total.';
            } else if (!bookingState.vehicleType) {
                guestLimitNote.textContent = 'Choose the vehicle your party will arrive in.';
            } else if (bookingState.vehicleType === 'car') {
                guestLimitNote.textContent = 'Car reservations allow up to five guests.';
            } else {
                guestLimitNote.textContent = 'The Barrens Field Pass allows up to eight guests.';
            }
            if (isOverLimit) {
                guestLimitNote.textContent += ' Remove ' + pluralize(totalGuests - guestLimit, 'guest', 'guests') + ' to continue.';
            }
            guestLimitNote.classList.toggle('is-over-limit', isOverLimit);

            adultsOutput.textContent = bookingState.adults;
            childrenOutput.textContent = bookingState.children;
            adultRate.textContent = bookingState.type === 'private' ? '/ included' : '/ $15 each';
            reviewReservation.textContent = reservationLastName
                ? reservationLastName + ' Party'
                : 'Your reservation';
            reviewArrivalSummary.textContent = bookingState.time
                ? 'Arrival ' + bookingState.time
                : 'Choose an arrival time';
            reviewExperience.textContent = bookingState.type === 'private'
                ? (getTierType() === 'private_presale'
                    ? 'Private Pass Presale' + formatPassSuffix(bookingState.passNumber)
                    : 'Private Barrens Pass' + formatPassSuffix(bookingState.passNumber))
                : 'Barrens Field Pass';
            reviewDate.textContent = bookingState.day
                ? formatBookingDate(bookingState.day + 'T12:00:00-04:00')
                : 'Choose a date';
            reviewTime.textContent = bookingState.time || 'Choose a time';
            reviewParty.textContent = partyParts.join(', ');
            var formattedTotal = bookingState.type === 'private'
                ? (getTierType() === 'private_presale' ? '$250' : '$300')
                : '$' + (bookingState.adults * 15);
            if (privateExperiencePrice) {
                privateExperiencePrice.textContent = getTierType() === 'private_presale'
                    ? '$250 / PARTY PRESALE'
                    : '$300 / PARTY';
            }
            reviewTotal.textContent = formattedTotal;
            paymentTotal.textContent = formattedTotal;
            var showFieldMessages = validationAttempted
                || Boolean(bookingState.slotId && (!needsVehicle() || bookingState.vehicleType)
                    && cardholderName.value.trim() && squareCard && turnstileToken);
            var nameIsMissing = showFieldMessages && !customerName.value.trim();
            var emailIsMissing = showFieldMessages && !customerEmail.value.trim();
            var emailIsInvalid = showFieldMessages && Boolean(customerEmail.value.trim())
                && !customerEmail.validity.valid;
            var postalCodeIsInvalid = showFieldMessages && Boolean(contactPostalCode.value.trim())
                && !contactPostalCode.validity.valid;
            var cardholderNameIsMissing = showFieldMessages && !cardholderName.value.trim();
            customerNameMessage.hidden = !nameIsMissing;
            customerEmailMessage.hidden = !emailIsMissing;
            customerEmailMessage.textContent = emailIsInvalid
                ? 'Please enter a valid email address.'
                : 'Please enter your email address. It is required for this reservation.';
            customerEmailMessage.hidden = !(emailIsMissing || emailIsInvalid);
            var confirmMismatch = Boolean(customerEmailConfirm.value.trim()) && !emailsMatch();
            var confirmMissing = validationAttempted && !customerEmailConfirm.value.trim();
            customerEmailConfirmMessage.textContent = confirmMissing ? 'Please re-enter your email address to confirm it.' : 'The email addresses do not match.';
            customerEmailConfirmMessage.hidden = !(confirmMismatch || confirmMissing);
            customerEmailConfirm.setAttribute('aria-invalid', (confirmMismatch || confirmMissing) ? 'true' : 'false');
            contactPostalCodeMessage.hidden = !postalCodeIsInvalid;
            cardholderNameMessage.hidden = !cardholderNameIsMissing;
            customerName.setAttribute('aria-invalid', nameIsMissing ? 'true' : 'false');
            customerEmail.setAttribute('aria-invalid', (emailIsMissing || emailIsInvalid) ? 'true' : 'false');
            contactPostalCode.setAttribute('aria-invalid', postalCodeIsInvalid ? 'true' : 'false');
            cardholderName.setAttribute('aria-invalid', cardholderNameIsMissing ? 'true' : 'false');
            var isPrivateBooking = bookingState.type === 'private';
            privateTerms.hidden = !isPrivateBooking;
            document.querySelector('.booking-payment-policy').hidden = isPrivateBooking;
            if (!isPrivateBooking) privateTermsCheck.checked = false;
            privateTermsMessage.hidden = !(isPrivateBooking && validationAttempted && !privateTermsCheck.checked);
            var bookingIsReady = isBookingReady();
            previewSubmit.classList.toggle('is-ready', bookingIsReady);
            previewSubmit.disabled = bookingState.submitting || bookingState.completed;
            if (validationAttempted && !bookingState.submitting && !bookingState.completed) {
                if (bookingIsReady) {
                    previewMessage.textContent = '';
                    previewMessage.classList.remove('is-error');
                } else {
                    previewMessage.textContent = getMissingRequirementMessage();
                }
            }
            updateCounterButtons();
        }

        function getMissingRequirementMessage() {
            var missing = [];
            if (!bookingState.day) missing.push('choose a reservation date');
            if (!bookingState.slotId) missing.push('choose an arrival time');
            if (needsVehicle() && !bookingState.vehicleType) missing.push('choose a vehicle');
            if (!customerName.value.trim()) missing.push('enter the reservation or party name');
            if (!customerEmail.value.trim()) {
                missing.push('enter your email address');
            } else if (!customerEmail.validity.valid) {
                missing.push('enter a valid email address');
            }
            if (!customerEmailConfirm.value.trim()) {
                missing.push('confirm your email address');
            } else if (!emailsMatch()) {
                missing.push('make both email addresses match');
            }
            if (!contactPostalCode.validity.valid) missing.push('correct the optional home ZIP code');
            if (!cardholderName.value.trim()) missing.push('enter the name shown on the card');
            if (!squareCard || !squarePayments) missing.push('wait for the secure card form');
            if (!turnstileToken) missing.push('complete the security check');
            if (bookingState.type === 'private' && !privateTermsCheck.checked) missing.push('confirm the Private Barrens Pass terms');
            return missing.length
                ? 'Please complete the highlighted fields and required selections above.'
                : 'Please complete the secure card details.';
        }

        function getVisibleSlots() {
            return bookingState.slots.filter(function (slot) {
                return slot.experience === bookingState.type;
            });
        }

        function resetWaitlistTurnstile() {
            if (!activeWaitlist) return;
            activeWaitlist.turnstileToken = '';
            if (window.turnstile && activeWaitlist.widgetId !== null) {
                window.turnstile.reset(activeWaitlist.widgetId);
            }
        }

        function removeWaitlistTurnstile() {
            if (
                activeWaitlist &&
                window.turnstile &&
                activeWaitlist.widgetId !== null
            ) {
                window.turnstile.remove(activeWaitlist.widgetId);
                activeWaitlist.widgetId = null;
                activeWaitlist.turnstileToken = '';
            }
        }

        function initializeWaitlistTurnstile(container, message) {
            if (!activeWaitlist || activeWaitlist.widgetId !== null) return;
            if (!turnstileConfig.siteKey) {
                message.textContent = 'Secure bot verification is not configured yet.';
                message.classList.add('is-error');
                return;
            }
            loadExternalScript(
                'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
            ).then(function () {
                if (!activeWaitlist || !container.isConnected) return;
                activeWaitlist.widgetId = window.turnstile.render(container, {
                    sitekey: turnstileConfig.siteKey,
                    action: 'reservation_waitlist',
                    callback: function (token) {
                        if (activeWaitlist) activeWaitlist.turnstileToken = token;
                    },
                    'expired-callback': function () {
                        if (activeWaitlist) activeWaitlist.turnstileToken = '';
                    },
                    'error-callback': function () {
                        if (activeWaitlist) activeWaitlist.turnstileToken = '';
                        message.textContent = 'Bot verification could not be loaded.';
                        message.classList.add('is-error');
                    }
                });
            }).catch(function (error) {
                message.textContent = 'Bot verification could not be loaded.';
                message.classList.add('is-error');
                console.error('Waitlist Turnstile failed to load', error);
            });
        }

        function createWaitlistForm(waveStartsAt, passType) {
            var form = document.createElement('form');
            var heading = document.createElement('strong');
            var fields = document.createElement('div');
            var nameLabel = document.createElement('label');
            var nameInput = document.createElement('input');
            var emailLabel = document.createElement('label');
            var emailInput = document.createElement('input');
            var websiteInput = document.createElement('input');
            var turnstile = document.createElement('div');
            var message = document.createElement('p');
            var actions = document.createElement('div');
            var cancel = document.createElement('button');
            var submit = document.createElement('button');

            form.className = 'booking-waitlist-form';
            heading.textContent = 'Join the ' + formatWaveTime(waveStartsAt) + ' waitlist';
            fields.className = 'booking-waitlist-fields';
            nameLabel.textContent = 'Name';
            nameInput.type = 'text';
            nameInput.name = 'name';
            nameInput.autocomplete = 'name';
            nameInput.maxLength = 120;
            nameInput.required = true;
            nameInput.value = customerName.value.trim();
            nameLabel.appendChild(nameInput);
            emailLabel.textContent = 'Email';
            emailInput.type = 'email';
            emailInput.name = 'email';
            emailInput.autocomplete = 'email';
            emailInput.maxLength = 254;
            emailInput.required = true;
            emailInput.value = customerEmail.value.trim();
            emailLabel.appendChild(emailInput);
            websiteInput.type = 'text';
            websiteInput.name = 'website_url';
            websiteInput.tabIndex = -1;
            websiteInput.autocomplete = 'off';
            websiteInput.className = 'booking-waitlist-honeypot';
            websiteInput.setAttribute('aria-hidden', 'true');
            fields.appendChild(nameLabel);
            fields.appendChild(emailLabel);
            turnstile.className = 'booking-waitlist-turnstile';
            message.className = 'booking-waitlist-message';
            message.setAttribute('role', 'status');
            message.setAttribute('aria-live', 'polite');
            actions.className = 'booking-waitlist-actions';
            cancel.type = 'button';
            cancel.className = 'booking-waitlist-cancel';
            cancel.textContent = 'Cancel';
            submit.type = 'submit';
            submit.className = 'booking-waitlist-submit';
            submit.textContent = 'Join Waitlist';
            actions.appendChild(cancel);
            actions.appendChild(submit);
            form.appendChild(heading);
            form.appendChild(fields);
            form.appendChild(websiteInput);
            form.appendChild(turnstile);
            form.appendChild(message);
            form.appendChild(actions);

            cancel.addEventListener('click', function () {
                removeWaitlistTurnstile();
                activeWaitlist = null;
                renderBookingTimes();
            });
            form.addEventListener('submit', function (event) {
                event.preventDefault();
                if (!activeWaitlist || activeWaitlist.submitting) return;
                message.classList.remove('is-error');
                if (!activeWaitlist.turnstileToken) {
                    message.textContent = 'Complete the security check first.';
                    message.classList.add('is-error');
                    return;
                }
                if (!waitlistApi) {
                    message.textContent = 'Waitlist signup is not configured yet.';
                    message.classList.add('is-error');
                    return;
                }
                activeWaitlist.submitting = true;
                submit.disabled = true;
                cancel.disabled = true;
                submit.textContent = 'Joining...';
                message.textContent = '';
                fetch(waitlistApi, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        name: nameInput.value,
                        email: emailInput.value,
                        pass_type: passType,
                        target_date: bookingState.day,
                        wave_time: formatWaveTimeValue(waveStartsAt),
                        wave_starts_at: waveStartsAt,
                        turnstile_token: activeWaitlist.turnstileToken,
                        website_url: websiteInput.value,
                        form_rendered_at: activeWaitlist.formRenderedAt,
                        submission_id: crypto.randomUUID()
                    })
                }).then(function (response) {
                    return response.json().catch(function () {
                        return {};
                    }).then(function (payload) {
                        if (!response.ok) {
                            throw new Error(payload.error || 'Waitlist signup failed.');
                        }
                        return payload;
                    });
                }).then(function (payload) {
                    message.textContent = payload.message ||
                        'You’re on the waitlist. We’ll email if this window opens.';
                    form.classList.add('is-complete');
                    fields.hidden = true;
                    turnstile.hidden = true;
                    actions.hidden = true;
                }).catch(function (error) {
                    message.textContent = error.message;
                    message.classList.add('is-error');
                }).finally(function () {
                    if (!activeWaitlist) return;
                    resetWaitlistTurnstile();
                    activeWaitlist.submitting = false;
                    submit.disabled = false;
                    cancel.disabled = false;
                    submit.textContent = 'Join Waitlist';
                });
            });

            initializeWaitlistTurnstile(turnstile, message);
            return form;
        }

        function renderBookingTimes() {
            removeWaitlistTurnstile();
            var slots = getVisibleSlots().filter(function (slot) {
                return getSlotDay(slot) === bookingState.day;
            });
            var waveGroups = new Map();
            var privateBookedWaveKeys = new Set(bookingState.privateBookedWaves.map(function (waveStartsAt) {
                return new Date(waveStartsAt).toISOString();
            }));
            var standardBookedWaveKeys = new Set(bookingState.standardBookedWaves.map(function (waveStartsAt) {
                return new Date(waveStartsAt).toISOString();
            }));
            timeGrid.innerHTML = '';

            if (!bookingState.day) {
                timeFieldset.disabled = true;
                timePrompt.textContent = 'Select an available date to see arrival times.';
                return;
            }

            timeFieldset.disabled = false;
            timePrompt.textContent = bookingState.type === 'private'
                ? 'THE PRIVATE BARRENS PASS RESERVES THE ENTIRE TWO HOUR WINDOW FOR ONE PARTY: UP TO FIVE ADULTS PLUS CHILDREN UNDER 13, EIGHT GUESTS TOTAL'
                : 'Four arrival times are offered within each two hour field access window, one car per time slot.';

            slots.forEach(function (slot) {
                var waveKey = new Date(slot.wave_starts_at).toISOString();
                if (!waveGroups.has(waveKey)) {
                    waveGroups.set(waveKey, []);
                }
                waveGroups.get(waveKey).push(slot);
            });

            bookingState.privateBookedWaves.forEach(function (waveStartsAt) {
                var waveKey = new Date(waveStartsAt).toISOString();
                if (getSlotDay({ starts_at: waveStartsAt }) === bookingState.day && !waveGroups.has(waveKey)) {
                    waveGroups.set(waveKey, []);
                }
            });
            bookingState.standardBookedWaves.forEach(function (waveStartsAt) {
                var waveKey = new Date(waveStartsAt).toISOString();
                if (getSlotDay({ starts_at: waveStartsAt }) === bookingState.day && !waveGroups.has(waveKey)) {
                    waveGroups.set(waveKey, []);
                }
            });

            if (bookingState.type === 'standard') {
                [6, 9, 12, 15, 18].forEach(function (hour) {
                    var waveKey = new Date(
                        bookingState.day + 'T' + String(hour).padStart(2, '0') + ':00:00-04:00'
                    ).toISOString();
                    if (!waveGroups.has(waveKey)) {
                        waveGroups.set(waveKey, []);
                    }
                });
            }

            Array.from(waveGroups.keys()).sort().forEach(function (waveStartsAt) {
                var waveSlots = waveGroups.get(waveStartsAt);
                var isPrivateBooked = privateBookedWaveKeys.has(waveStartsAt);
                var isStandardBooked = bookingState.type === 'private'
                    && standardBookedWaveKeys.has(waveStartsAt);
                var hasOpenStandardSlot = waveSlots.some(function (slot) {
                    return slot.experience === 'standard';
                });
                var isSoldOut = bookingState.type === 'private'
                    ? (isPrivateBooked || isStandardBooked)
                    : (isPrivateBooked ||
                        (standardBookedWaveKeys.has(waveStartsAt) && !hasOpenStandardSlot));
                var waveLabel = formatWaveTime(waveStartsAt);
                var wave = document.createElement('div');
                var waveHeading = document.createElement('div');
                var waveTime = document.createElement('strong');
                var waveNote = document.createElement('span');
                var waveOptions = document.createElement('div');
                var sunsetSafety = null;
                wave.className = 'booking-time-wave';
                wave.classList.toggle('is-private-booked', isPrivateBooked);
                wave.classList.toggle('is-standard-booked', isStandardBooked);
                wave.setAttribute('role', 'group');
                wave.setAttribute(
                    'aria-label',
                    waveLabel === '6 PM'
                        ? '6 PM sunset window, guests must exit the fields by dusk, picking after dark is not permitted'
                        : waveLabel + ' two hour window'
                            + (isPrivateBooked ? ', Private Barrens Pass booked' : '')
                            + (isStandardBooked ? ', standard reservations booked' : '')
                );
                waveHeading.className = 'booking-time-wave-heading';
                waveTime.textContent = waveLabel;
                waveNote.textContent = isPrivateBooked
                    ? 'PRIVATE WINDOW'
                    : (waveLabel === '6 PM' ? 'SUNSET WINDOW' : 'TWO HOUR WINDOW');
                waveOptions.className = 'booking-time-wave-options';
                waveHeading.appendChild(waveTime);
                waveHeading.appendChild(waveNote);
                wave.appendChild(waveHeading);

                if (isPrivateBooked || isStandardBooked) {
                    var bookedMessage = document.createElement('strong');
                    bookedMessage.className = 'booking-private-booked-message';
                    bookedMessage.textContent = isPrivateBooked
                        ? 'PRIVATE PASS BOOKED'
                        : 'STANDARD BOOKINGS IN THIS WINDOW';
                    waveOptions.appendChild(bookedMessage);
                } else {
                    if (bookingState.type === 'standard') {
                        var openSlotsByTime = new Map(waveSlots.map(function (slot) {
                            return [new Date(slot.starts_at).getTime(), slot];
                        }));
                        waveSlots = [0, 10, 20, 30].map(function (minute) {
                            var expectedTime = new Date(new Date(waveStartsAt).getTime() + minute * 60 * 1000);
                            return openSlotsByTime.get(expectedTime.getTime()) || {
                                id: null,
                                starts_at: expectedTime.toISOString(),
                                wave_starts_at: waveStartsAt,
                                experience: 'standard',
                                isBooked: true
                            };
                        });
                    }
                    waveSlots.sort(function (firstSlot, secondSlot) {
                        return firstSlot.starts_at.localeCompare(secondSlot.starts_at);
                    }).forEach(function (slot) {
                        var timeButton = document.createElement('button');
                        var time = formatBookingTime(slot.starts_at);
                        timeButton.type = 'button';
                        timeButton.className = 'booking-time-option';
                        timeButton.textContent = time;
                        timeButton.title = slot.isBooked ? time + ' — booked' : 'Choose ' + time;

                        if (slot.isBooked) {
                            timeButton.classList.add('is-booked');
                            timeButton.disabled = true;
                            timeButton.setAttribute('aria-label', time + ', booked');
                        }

                        if (slot.id && slot.id === bookingState.slotId) {
                            timeButton.classList.add('is-selected');
                            timeButton.setAttribute('aria-pressed', 'true');
                        } else {
                            timeButton.setAttribute('aria-pressed', 'false');
                        }

                        if (!slot.isBooked) {
                            timeButton.addEventListener('click', function () {
                                bookingState.time = time;
                                bookingState.slotId = slot.id;
                                previewMessage.textContent = '';
                                renderBookingTimes();
                                updateBookingReview();
                                initializeTurnstile();
                                initializeSquarePayment();
                            });
                        }
                        waveOptions.appendChild(timeButton);
                    });
                }
                wave.appendChild(waveOptions);
                if (waveLabel === '6 PM' && !isPrivateBooked) {
                    sunsetSafety = document.createElement('p');
                    sunsetSafety.className = 'booking-sunset-safety';
                    sunsetSafety.textContent = 'Guests must exit the fields by dusk. Picking after dark is not permitted.';
                    wave.appendChild(sunsetSafety);
                }
                timeGrid.appendChild(wave);
            });
        }

        function selectBookingDay(dayKey, button) {
            bookingState.day = dayKey;
            bookingState.time = null;
            bookingState.slotId = null;
            previewMessage.textContent = '';
            calendarDays.querySelectorAll('.booking-calendar-day').forEach(function (dayButton) {
                var isSelected = dayButton === button;
                dayButton.classList.toggle('is-selected', isSelected);
                dayButton.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
            });
            renderBookingTimes();
            updateBookingReview();
        }

        function renderBookingCalendar() {
            var visibleDays = new Set(getVisibleSlots().map(getSlotDay));
            bookingState.privateBookedWaves.forEach(function (waveStartsAt) {
                visibleDays.add(getSlotDay({ starts_at: waveStartsAt }));
            });
            bookingState.standardBookedWaves.forEach(function (waveStartsAt) {
                visibleDays.add(getSlotDay({ starts_at: waveStartsAt }));
            });
            var openDays = new Set(getVisibleSlots().map(getSlotDay));
            calendarDays.innerHTML = '';

            for (var day = 1; day <= 31; day += 1) {
            var date = new Date(2027, 7, day);
            var dayKey = '2027-08-' + String(day).padStart(2, '0');
            var dateButton = document.createElement('button');
            dateButton.type = 'button';
            dateButton.className = 'booking-calendar-day';
            dateButton.textContent = day;
            dateButton.disabled = !visibleDays.has(dayKey);
            dateButton.setAttribute('aria-label', formatBookingDate(date) + (dateButton.disabled ? ', unavailable' : ', available'));
            dateButton.setAttribute('aria-pressed', bookingState.day === dayKey ? 'true' : 'false');
            dateButton.classList.toggle('is-selected', bookingState.day === dayKey);

            (function (bookingDayKey, bookingDayButton) {
                bookingDayButton.addEventListener('click', function () {
                    selectBookingDay(bookingDayKey, bookingDayButton);
                    if (visibleDays.has(bookingDayKey) && !openDays.has(bookingDayKey)) {
                        openUpickAlerts(bookingState.type, bookingDayKey);
                    }
                });
            }(dayKey, dateButton));

            calendarDays.appendChild(dateButton);
            }
        }

        var alertsApi = window.THE_BARRENS_UPICK_ALERTS_API || '';
        var alertsDialog = document.getElementById('upickAlertsDialog');
        var alertsState = { selections: [], widgetId: null, token: '' };
        var MAX_ALERT_SELECTIONS = 10;
        // Season window for waitlist picks; update each season.
        var ALERT_SEASON = { start: '2027-08-01', end: '2027-08-31', label: 'August 2027' };
        var ALERT_WAVE_LABELS = { any: 'Any time', '06:00': '6 AM', '09:00': '9 AM', '12:00': '12 PM', '15:00': '3 PM', '18:00': '6 PM' };

        function formatAlertTagDate(isoDate) {
            return new Date(isoDate + 'T12:00:00-04:00').toLocaleDateString('en-US', {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                timeZone: 'America/New_York'
            });
        }

        function renderAlertsTag() {
            var tag = document.getElementById('upickAlertsTag');
            var list = document.getElementById('upickAlertsSelections');
            tag.textContent = alertsState.selections.length ? '' : 'Any available date';
            list.textContent = '';
            alertsState.selections.forEach(function (entry, index) {
                var item = document.createElement('li');
                var label = document.createElement('span');
                var remove = document.createElement('button');
                label.textContent = formatAlertTagDate(entry.date) + ' \u00b7 ' + ALERT_WAVE_LABELS[entry.wave_time];
                remove.type = 'button';
                remove.className = 'upick-alerts-tag-remove';
                remove.setAttribute('aria-label', 'Remove ' + label.textContent);
                remove.innerHTML = '&times;';
                remove.addEventListener('click', function () {
                    alertsState.selections.splice(index, 1);
                    renderAlertsTag();
                });
                item.appendChild(label);
                item.appendChild(remove);
                list.appendChild(item);
            });
        }

        function addAlertSelection() {
            var status = document.getElementById('upickAlertsStatus');
            var date = document.getElementById('upickAlertsDate').value;
            var waveTime = document.getElementById('upickAlertsWave').value;
            status.classList.remove('is-error', 'is-success');
            status.textContent = '';
            if (!date) {
                status.textContent = 'Choose a date to add.';
                status.classList.add('is-error');
                return;
            }
            if (date < ALERT_SEASON.start || date > ALERT_SEASON.end || new Date(date + 'T12:00:00Z').getUTCDay() === 0) {
                status.textContent = 'Choose a Monday through Saturday in ' + ALERT_SEASON.label + '.';
                status.classList.add('is-error');
                return;
            }
            if (alertsState.selections.length >= MAX_ALERT_SELECTIONS) {
                status.textContent = 'You can add up to ' + MAX_ALERT_SELECTIONS + ' dates and times.';
                status.classList.add('is-error');
                return;
            }
            var exists = alertsState.selections.some(function (entry) {
                return entry.date === date && entry.wave_time === waveTime;
            });
            if (!exists) alertsState.selections.push({ date: date, wave_time: waveTime });
            renderAlertsTag();
        }
        function resetAlertsTurnstile() {
            alertsState.token = '';
            if (window.turnstile && alertsState.widgetId !== null) {
                window.turnstile.reset(alertsState.widgetId);
            }
        }

        function openUpickAlerts(passType, isoDate) {
            if (!alertsDialog || typeof alertsDialog.showModal !== 'function') return;
            var status = document.getElementById('upickAlertsStatus');
            var container = document.getElementById('upickAlertsTurnstile');
            var submit = document.getElementById('upickAlertsSubmit');
            alertsState.selections = [];
            var dateInput = document.getElementById('upickAlertsDate');
            dateInput.min = ALERT_SEASON.start;
            dateInput.max = ALERT_SEASON.end;
            dateInput.value = isoDate || '';
            document.getElementById('upickAlertsType').value = passType === 'private' ? 'private' : 'standard';
            status.textContent = '';
            status.classList.remove('is-error', 'is-success');
            submit.disabled = false;
            renderAlertsTag();
            if (!alertsDialog.open) alertsDialog.showModal();
            if (alertsState.widgetId !== null) {
                resetAlertsTurnstile();
                return;
            }
            if (!turnstileConfig.siteKey) {
                status.textContent = 'Secure bot verification is not configured yet.';
                status.classList.add('is-error');
                return;
            }
            loadExternalScript(
                'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
            ).then(function () {
                if (alertsState.widgetId !== null) return;
                alertsState.widgetId = window.turnstile.render(container, {
                    sitekey: turnstileConfig.siteKey,
                    action: 'upick_alerts',
                    callback: function (token) { alertsState.token = token; },
                    'expired-callback': function () { alertsState.token = ''; },
                    'error-callback': function () {
                        alertsState.token = '';
                        status.textContent = 'Bot verification could not be loaded.';
                        status.classList.add('is-error');
                    }
                });
            }).catch(function (error) {
                status.textContent = 'Bot verification could not be loaded.';
                status.classList.add('is-error');
                console.error('Alerts Turnstile failed to load', error);
            });
        }

        function initializeUpickAlerts() {
            if (!alertsDialog) return;
            var form = document.getElementById('upickAlertsForm');
            var status = document.getElementById('upickAlertsStatus');
            var submit = document.getElementById('upickAlertsSubmit');
            var email = document.getElementById('upickAlertsEmail');

            document.getElementById('upickAlertsOpen').addEventListener('click', function () {
                openUpickAlerts(bookingState.type, null);
            });
            document.getElementById('upickAlertsAdd').addEventListener('click', addAlertSelection);
            document.getElementById('upickAlertsClose').addEventListener('click', function () {
                alertsDialog.close();
            });
            alertsDialog.addEventListener('click', function (event) {
                if (event.target === alertsDialog) alertsDialog.close();
            });

            form.addEventListener('submit', function (event) {
                event.preventDefault();
                status.classList.remove('is-error', 'is-success');
                var address = email.value.trim();
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
                    status.textContent = 'Please enter a valid email address.';
                    status.classList.add('is-error');
                    email.focus();
                    return;
                }
                var alertName = document.getElementById('upickAlertsName').value.trim();
                if (alertsState.selections.length && !alertName) {
                    status.textContent = 'Please enter your name so we can queue you.';
                    status.classList.add('is-error');
                    document.getElementById('upickAlertsName').focus();
                    return;
                }
                if (!alertsState.token) {
                    status.textContent = 'Please complete the bot verification.';
                    status.classList.add('is-error');
                    return;
                }
                if (!alertsApi) {
                    status.textContent = 'Waitlist alerts are not available right now.';
                    status.classList.add('is-error');
                    return;
                }
                submit.disabled = true;
                status.textContent = 'Saving…';
                fetch(alertsApi, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        email: address,
                        pass_type: document.getElementById('upickAlertsType').value,
                        name: alertName,
                        selections: alertsState.selections,
                        turnstile_token: alertsState.token,
                        website_url: document.getElementById('upickAlertsWebsite').value
                    })
                }).then(function (response) {
                    return response.json().catch(function () { return {}; }).then(function (data) {
                        if (!response.ok) throw new Error(data.error || 'Could not join the waitlist.');
                        status.textContent = data.message || "You're on the list.";
                        status.classList.add('is-success');
                        form.reset();
                        alertsState.selections = [];
                        renderAlertsTag();
                        alertsState.token = '';
                    });
                }).catch(function (error) {
                    status.textContent = error.message;
                    status.classList.add('is-error');
                    submit.disabled = false;
                    resetAlertsTurnstile();
                });
            });
        }

        initializeUpickAlerts();

        function getLocalPreviewPrivateBookedWaves() {
            return [
                '2027-08-03T12:00:00-04:00',
                '2027-08-07T09:00:00-04:00',
                '2027-08-07T12:00:00-04:00',
                '2027-08-07T15:00:00-04:00',
                '2027-08-07T18:00:00-04:00'
            ];
        }

        function getLocalPreviewSlots() {
            var slots = [];
            var slotNumber = 0;
            var privateBookedWaves = new Set(getLocalPreviewPrivateBookedWaves());
            [2, 3, 4, 5, 6, 7, 9].forEach(function (day) {
                [6, 9, 12, 15, 18].forEach(function (hour) {
                    var date = '2027-08-' + String(day).padStart(2, '0');
                    var time = String(hour).padStart(2, '0') + ':00:00-04:00';
                    var waveStartsAt = date + 'T' + time;
                    if (privateBookedWaves.has(waveStartsAt)) {
                        return;
                    }
                    slotNumber += 1;
                    slots.push({
                        id: 'preview-private-' + slotNumber,
                        starts_at: waveStartsAt,
                        wave_starts_at: waveStartsAt,
                        experience: 'private'
                    });
                    [0, 10, 20, 30].forEach(function (minute) {
                        slotNumber += 1;
                        slots.push({
                            id: 'preview-standard-' + slotNumber,
                            starts_at: date + 'T' + String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0') + ':00-04:00',
                            wave_starts_at: waveStartsAt,
                            experience: 'standard'
                        });
                    });
                });
            });
            return slots;
        }

        function useLocalPreviewAvailability() {
            var isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
            if (!window.THE_BARRENS_LOCAL_PREVIEW || !isLocal) {
                return false;
            }
            bookingState.slots = getLocalPreviewSlots();
            bookingState.privateBookedWaves = getLocalPreviewPrivateBookedWaves();
            bookingState.standardBookedWaves = [
                '2027-08-03T09:00:00-04:00'
            ];
            bookingState.availabilityLoaded = true;
            renderPresaleCounters({ privatePresaleLimit: 20, privatePresaleClaimed: 1 });
            availabilityMessage.textContent = 'Local preview availability only. These times are not live reservations.';
            availabilityRetry.hidden = true;
            renderBookingCalendar();
            renderBookingTimes();
            updateBookingReview();
            return true;
        }

        // A waitlist notice locks one spot to its recipient, so the public
        // availability hides it; merge it back in for them.
        var waitlistToken = new URLSearchParams(window.location.search).get('waitlist') || '';
        var waitlistClaim = null;
        function mergeWaitlistSlot() {
            var manageApi = window.THE_BARRENS_MANAGE_API || {};
            if (!waitlistToken || !manageApi.waitlistStatus) {
                return Promise.resolve();
            }
            return fetch(manageApi.waitlistStatus, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ token: waitlistToken })
            }).then(function (response) {
                return response.ok ? response.json() : null;
            }).then(function (claim) {
                if (!claim || !claim.active || !claim.slot_id) {
                    return;
                }
                waitlistClaim = claim;
                var present = bookingState.slots.some(function (slot) {
                    return slot.id === claim.slot_id;
                });
                if (!present) {
                    bookingState.slots.push({
                        id: claim.slot_id,
                        starts_at: claim.starts_at,
                        wave_starts_at: claim.wave_starts_at,
                        experience: claim.experience,
                        released: true
                    });
                }
            }).catch(function () {});
        }
        function loadAvailability() {
            if (!reservationApi) {
                if (useLocalPreviewAvailability()) {
                    return Promise.resolve();
                }
                availabilityMessage.textContent = 'Online reservations are not configured yet. Please check back soon.';
                availabilityRetry.hidden = true;
                renderBookingCalendar();
                return Promise.resolve();
            }

            availabilityMessage.textContent = 'Loading open field windows...'; availabilityMessage.classList.remove('is-error');
            availabilityRetry.hidden = true;
            return fetch(reservationApi, { headers: { Accept: 'application/json' } })
                .then(function (response) {
                    if (!response.ok) {
                        throw new Error('Availability request failed');
                    }
                    return response.json();
                })
                .then(function (data) {
                    bookingState.slots = Array.isArray(data.slots) ? data.slots : [];
                    return mergeWaitlistSlot().then(function () { return data; });
                })
                .then(function (data) {
                    bookingState.privateBookedWaves = Array.isArray(data.privateBookedWaves)
                        ? data.privateBookedWaves
                        : [];
                    bookingState.standardBookedWaves = Array.isArray(data.standardBookedWaves)
                        ? data.standardBookedWaves
                        : [];
                    bookingState.privatePresaleExpiresAt =
                        typeof data.privatePresaleExpiresAt === 'string'
                            ? data.privatePresaleExpiresAt
                            : null;
                    if (waitlistClaim) {
                        var claimWave = new Date(waitlistClaim.wave_starts_at).toISOString();
                        var isClaimWave = function (waveStartsAt) {
                            return new Date(waveStartsAt).toISOString() === claimWave;
                        };
                        bookingState.privateBookedWaves = bookingState.privateBookedWaves.filter(function (w) { return !isClaimWave(w); });
                        bookingState.standardBookedWaves = bookingState.standardBookedWaves.filter(function (w) { return !isClaimWave(w); });
                    }
                    bookingState.availabilityLoaded = true;
                    renderPresaleCounters(data);
                    bookingState.passNumber = (waitlistClaim && waitlistClaim.pass_number) || data.nextPrivatePassNumber || null;
                    updateBookingReview();
                    availabilityMessage.textContent = bookingState.slots.length
                        ? ''
                        : 'No field windows are open right now. Please check back as crop conditions develop.';
                    availabilityRetry.hidden = true;
                    renderBookingCalendar();
                    if (waitlistClaim) {
                        var claimedSlot = bookingState.slots.filter(function (s) { return s.id === waitlistClaim.slot_id; })[0];
                        if (claimedSlot) {
                            bookingState.day = getSlotDay(claimedSlot);
                            bookingState.time = formatBookingTime(claimedSlot.starts_at);
                            bookingState.slotId = claimedSlot.id;
                            renderBookingCalendar();
                        }
                    }
                    renderBookingTimes();
                    updateBookingReview();
                    if (waitlistClaim && bookingState.slotId) {
                        initializeTurnstile();
                        initializeSquarePayment();
                        availabilityMessage.textContent = 'Your waitlist spot is selected. Complete checkout below to claim it.';
                        var checkout = document.getElementById('bookingReviewTitle') || timeGrid;
                        checkout.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }
                })
                .catch(function () {
                    if (useLocalPreviewAvailability()) {
                        return;
                    }
                    availabilityMessage.textContent = 'Open times could not be loaded. Please try again.'; availabilityMessage.classList.add('is-error');
                    availabilityRetry.hidden = false;
                    renderBookingCalendar();
                });
        }

        availabilityRetry.addEventListener('click', loadAvailability);

        experienceButtons.forEach(function (button) {
            button.addEventListener('click', function () {
                bookingState.type = button.getAttribute('data-booking-type');
                clampParty();
                bookingState.day = null;
                bookingState.time = null;
                bookingState.slotId = null;
                previewMessage.textContent = '';
                experienceButtons.forEach(function (option) {
                    var isSelected = option === button;
                    option.classList.toggle('is-selected', isSelected);
                    option.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
                });
                renderBookingCalendar();
                renderBookingTimes();
                updateBookingReview();
            });
        });

        customerName.addEventListener('input', updateBookingReview);
        customerEmail.addEventListener('input', updateBookingReview);
        customerEmailConfirm.addEventListener('input', updateBookingReview);
        contactPostalCode.addEventListener('input', updateBookingReview);
        cardholderName.addEventListener('input', updateBookingReview);
        vehicleButtons.forEach(function (button) {
            button.addEventListener('click', function () {
                bookingState.vehicleType = button.getAttribute('data-booking-vehicle');
                clampParty();
                previewMessage.textContent = '';
                vehicleButtons.forEach(function (option) {
                    var isSelected = option === button;
                    option.classList.toggle('is-selected', isSelected);
                    option.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
                });
                updateBookingReview();
            });
        });
        paymentRetry.addEventListener('click', initializeSquarePayment);

        counterButtons.forEach(function (button) {
            button.addEventListener('click', function () {
                var counter = button.getAttribute('data-counter');
                var direction = button.getAttribute('data-direction');
                bookingState[counter] += direction === 'increase' ? 1 : -1;
                previewMessage.textContent = '';
                updateBookingReview();
            });
        });

        function setPaymentProgressMessage(message, state) {
            previewMessage.textContent = message;
            previewMessage.classList.remove('is-error', 'is-processing', 'is-success');
            previewMessage.classList.add('is-' + state);
        }

        bookingForm.addEventListener('submit', function (event) {
            event.preventDefault();
            if (!isBookingReady(true)) {
                validationAttempted = true;
                setPaymentProgressMessage(getMissingRequirementMessage(), 'error');
                updateBookingReview();
                return;
            }

            bookingState.submitting = true;
            previewSubmit.textContent = 'PROCESSING PAYMENT...';
            setPaymentProgressMessage('Securing your reservation...', 'processing');
            updateBookingReview();

            var nameParts = cardholderName.value.trim().split(/\s+/);
            var billingContact = {
                givenName: nameParts.shift() || '',
                familyName: nameParts.join(' '),
                email: customerEmail.value.trim(),
                countryCode: 'US'
            };
            var heldReservation;

            return fetch(squareConfig.holdApi, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({
                    slot_id: bookingState.slotId,
                    tier_type: getTierType(),
                    adult_count: bookingState.adults,
                    child_count: bookingState.children,
                    vehicle_type: needsVehicle() ? bookingState.vehicleType : 'unspecified',
                    guest_name: customerName.value.trim(),
                    guest_email: customerEmail.value.trim(),
                    guest_postal_code: contactPostalCode.value.trim() || null,
                    turnstile_token: turnstileToken,
                    invite_token: inviteToken || null,
                    website_url: websiteHoneypot.value,
                    form_rendered_at: formRenderedAt
                })
            }).then(function (response) {
                return response.json().then(function (data) {
                    if (!response.ok) {
                        throw new Error(data.error || 'Reservation could not be held.');
                    }
                    return data;
                });
            }).then(function (hold) {
                heldReservation = hold;
                reviewTotal.textContent = '$' + hold.amount;
                paymentTotal.textContent = '$' + hold.amount;
                setPaymentProgressMessage('Verifying your card securely...', 'processing');
                return squareCard.tokenize({
                    amount: hold.amount,
                    currencyCode: hold.currency,
                    intent: 'CHARGE',
                    customerInitiated: true,
                    sellerKeyedIn: false,
                    billingContact: billingContact
                });
            }).then(function (tokenization) {
                if (tokenization.status !== 'OK' || !tokenization.token) {
                    throw new Error('Card details could not be verified. Please check them and try again.');
                }
                return squarePayments.verifyBuyer(tokenization.token, {
                    amount: heldReservation.amount,
                    currencyCode: heldReservation.currency,
                    intent: 'CHARGE',
                    billingContact: billingContact
                }).then(function (verification) {
                    return {
                        sourceId: tokenization.token,
                        verificationToken: verification.token
                    };
                });
            }).then(function (paymentTokens) {
                return fetch(squareConfig.paymentApi, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({
                        reservation_id: heldReservation.reservation_id,
                        source_id: paymentTokens.sourceId,
                        verification_token: paymentTokens.verificationToken
                    })
                });
            }).then(function (response) {
                return response.json().then(function (data) {
                    if (!response.ok) {
                        throw new Error(data.error || 'Payment could not be completed.');
                    }
                    return data;
                });
            }).then(function (data) {
                bookingState.submitting = false;
                bookingState.completed = true;
                previewSubmit.textContent = 'PAYMENT RECEIVED';
                setPaymentProgressMessage('Payment received. Signed confirmation is processing.', 'success');
                updateBookingReview();
                showBookingConfirmation(data);

                waitForReservationConfirmation(data, 0).then(function (statusData) {
                    if (statusData.status !== 'confirmed') {
                        return;
                    }
                    previewSubmit.textContent = 'RESERVATION CONFIRMED';
                    setPaymentProgressMessage(
                        'Payment verified. Reservation ' + statusData.reservation_id + ' is confirmed.',
                        'success'
                    );
                    confirmationTitle.textContent = 'Your field window is reserved.';
                    if (statusData.pass_number && bookingState.type === 'private') {
                        confirmationExperience.textContent = (getTierType() === 'private_presale' ? 'Private Pass Presale' : 'Private Barrens Pass') + formatPassSuffix(statusData.pass_number);
                    }
                    if (statusData.receipt_url) {
                        confirmationReceipt.href = statusData.receipt_url;
                        confirmationReceipt.hidden = false;
                    }
                    loadAvailability();
                }).catch(function () {
                    confirmationTitle.textContent = 'Payment received. Confirmation is delayed.';
                });
            }).catch(function (error) {
                bookingState.submitting = false;
                previewSubmit.innerHTML = 'PAY &amp; CONFIRM <span aria-hidden="true">&rarr;</span>';
                setPaymentProgressMessage(error.message, 'error');
                turnstileToken = '';
                if (window.turnstile && turnstileWidgetId !== null) {
                    window.turnstile.reset(turnstileWidgetId);
                }
                loadAvailability();
                updateBookingReview();
            });
        });

        var bookingResult = new URLSearchParams(window.location.search).get('booking');
        if (bookingResult === 'success') {
            setPaymentProgressMessage(
                'Payment received. Your confirmation is on its way by email.',
                'success'
            );
        } else if (bookingResult === 'cancelled') {
            setPaymentProgressMessage('Checkout was cancelled. No payment was taken.', 'error');
        }

        renderBookingCalendar();
        renderBookingTimes();
        updateBookingReview();

        var requestedExperience = new URLSearchParams(window.location.search).get('experience');
        var requestedExperienceButton = bookingForm.querySelector(
            '[data-booking-type="' + (requestedExperience === 'private' ? 'private' : 'standard') + '"]'
        );
        if (requestedExperienceButton) {
            requestedExperienceButton.click();
        }
        loadAvailability();
    }

    // --- Get Updates Popup ---
    var popupOverlay = document.getElementById('followBuildPopup');
    if (popupOverlay) {
        var popupForm = document.getElementById('popupForm');
        var popupClose = document.getElementById('popupClose');
        var popupShown = sessionStorage.getItem('followBuildPopupShown') === 'true';

        var showPopup = function () {
            if (popupShown) {
                return;
            }
            popupShown = true;
            sessionStorage.setItem('followBuildPopupShown', 'true');
            popupOverlay.hidden = false;
            requestAnimationFrame(function () {
                requestAnimationFrame(function () {
                    popupOverlay.classList.add('is-visible');
                });
            });
        };

        var forceShowPopup = function () {
            popupShown = true;
            sessionStorage.setItem('followBuildPopupShown', 'true');
            popupOverlay.hidden = false;
            requestAnimationFrame(function () {
                requestAnimationFrame(function () {
                    popupOverlay.classList.add('is-visible');
                });
            });
        };

        var hidePopup = function () {
            popupOverlay.classList.remove('is-visible');
            setTimeout(function () {
                popupOverlay.hidden = true;
            }, 300);
        };

        if (!popupShown) {
            if (document.body.classList.contains('home-page-body')) {
                window.addEventListener('scroll', function onFirstScroll() {
                    window.removeEventListener('scroll', onFirstScroll);
                    showPopup();
                }, { once: true, passive: true });
            } else if (document.querySelector('.contact-page-shell')) {
                setTimeout(showPopup, 1000);
            }
        }

        document.querySelectorAll('.js-open-follow-popup').forEach(function (trigger) {
            trigger.addEventListener('click', forceShowPopup);
        });

        if (popupClose) {
            popupClose.addEventListener('click', hidePopup);
        }

        popupOverlay.addEventListener('click', function (e) {
            if (e.target === popupOverlay) {
                hidePopup();
            }
        });

        if (popupForm) {
            var popupSignup = document.getElementById('popupSignup');
            var popupSuccess = document.getElementById('popupSuccess');
            var popupEmailInput = document.getElementById('popup-email');
            var popupNameInput = document.getElementById('popup-name');
            var popupJoinBtn = popupForm.querySelector('.popup-join-btn');
            var mlScriptUrl = 'https://script.google.com/macros/s/AKfycbzx_RPxwXVqqibnEF9v4IZ62XPFJW2Fb9EE7XU53fIEIBX-_q5p9neXBFmNfSY7yboF/exec';

            popupForm.addEventListener('submit', function (e) {
                e.preventDefault();

                var email = popupEmailInput ? popupEmailInput.value.trim() : '';
                var name = popupNameInput ? popupNameInput.value.trim() : '';
                if (!email) {
                    return;
                }

                if (popupJoinBtn) {
                    popupJoinBtn.disabled = true;
                }

                fetch(mlScriptUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    body: JSON.stringify({ type: 'newsletter', email: email, name: name })
                })
                    .then(function (response) {
                        return response.json();
                    })
                    .then(function (result) {
                        if (popupJoinBtn) {
                            popupJoinBtn.disabled = false;
                        }
                        if (!result || !result.success) {
                            alert('Something went wrong signing you up. Please try again.');
                            return;
                        }
                        popupForm.reset();
                        if (popupSignup && popupSuccess) {
                            popupSignup.hidden = true;
                            popupSuccess.hidden = false;
                            requestAnimationFrame(function () {
                                popupSuccess.classList.add('is-visible');
                            });
                        }
                    })
                    .catch(function () {
                        if (popupJoinBtn) {
                            popupJoinBtn.disabled = false;
                        }
                        alert('Something went wrong signing you up. Please try again.');
                    });
            });
        }
    }

})();
