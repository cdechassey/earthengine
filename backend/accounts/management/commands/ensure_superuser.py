"""Crée ou met à jour un superutilisateur (username = email par défaut)."""

from __future__ import annotations

import os

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError

User = get_user_model()


class Command(BaseCommand):
    help = (
        "Crée ou met à jour un superutilisateur. "
        "Mot de passe : --password ou BOOTSTRAP_SUPERUSER_PASSWORD."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--email",
            default="cdechassey@gmail.com",
            help="Email enregistré sur le compte (défaut : cdechassey@gmail.com).",
        )
        parser.add_argument(
            "--username",
            default=None,
            help="Nom d’utilisateur Django (défaut : identique à l’email).",
        )
        parser.add_argument(
            "--password",
            default=None,
            help="Mot de passe ; sinon variable BOOTSTRAP_SUPERUSER_PASSWORD.",
        )

    def handle(self, *args, **options):
        email = (options["email"] or "").strip()
        username = (options["username"] or email or "").strip()
        password_src = options["password"] or os.environ.get(
            "BOOTSTRAP_SUPERUSER_PASSWORD", ""
        )
        password = (password_src or "").strip()
        if not email:
            raise CommandError("--email requis")
        if not username:
            raise CommandError("--username ou email requis")
        if not password:
            raise CommandError(
                "Mot de passe requis : --password ou BOOTSTRAP_SUPERUSER_PASSWORD"
            )

        user, created = User.objects.get_or_create(
            username=username,
            defaults={
                "email": email,
                "is_staff": True,
                "is_superuser": True,
            },
        )
        if not created:
            user.email = email or user.email
            user.is_staff = True
            user.is_superuser = True
        user.set_password(password)
        user.save()
        label = "Créé" if created else "Mis à jour"
        self.stdout.write(
            self.style.SUCCESS(f"{label} superuser « {username} » ({user.email or email}).")
        )
