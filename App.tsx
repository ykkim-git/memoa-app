import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';
import { supabase } from './lib/supabase';

type Group = {
  id: string;
  name: string;
  owner_id: string;
};

type Task = {
  id: string;
  group_id: string;
  created_by: string;
  title: string;
  due_at: string | null;
  timezone: string;
  is_completed: boolean;
  completed_at: string | null;
  completed_by: string | null;
  created_at: string;
  deleted_at: string | null;
};

const MAX_FAVORITES = 3;
const favoritesStorageKey = (userId: string) => `memoa-favorites-${userId}`;

function getErrorMessage(error: unknown) {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return '잠시 후 다시 시도해 주세요.';
}

export default function App() {
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [voiceMessage, setVoiceMessage] = useState('말하기 버튼을 누르고 편하게 말씀해 주세요.');
  const [userId, setUserId] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<Group | null>(null);
  const [groupName, setGroupName] = useState('우리 가족');
  const [displayName, setDisplayName] = useState('나');
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [inviteExpiresAt, setInviteExpiresAt] = useState<string | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [isInitializing, setIsInitializing] = useState(true);
  const [isLoadingTasks, setIsLoadingTasks] = useState(false);
  const [isCreatingGroup, setIsCreatingGroup] = useState(false);
  const [isIssuingInvite, setIsIssuingInvite] = useState(false);
  const [isJoiningGroup, setIsJoiningGroup] = useState(false);
  const [isSavingTask, setIsSavingTask] = useState(false);
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null);
  const [backendMessage, setBackendMessage] = useState('');

  useSpeechRecognitionEvent('start', () => {
    setIsListening(true);
    setVoiceMessage('듣고 있어요. 말씀을 마치면 잠시 기다려 주세요.');
  });

  useSpeechRecognitionEvent('end', () => {
    setIsListening(false);
    setVoiceMessage((current) =>
      current.startsWith('인식 실패') ? current : '인식된 문장을 확인하고 필요한 부분을 고쳐 주세요.',
    );
  });

  useSpeechRecognitionEvent('result', (event) => {
    const recognizedText = event.results[0]?.transcript;
    if (recognizedText) setTranscript(recognizedText);
  });

  useSpeechRecognitionEvent('error', (event) => {
    setIsListening(false);
    const reason = event.error === 'no-speech'
      ? '말소리가 들리지 않았어요. 마이크에 가까이 대고 다시 말해 주세요.'
      : event.error === 'not-allowed'
        ? '마이크 권한이 필요해요. Android 설정에서 memoa의 마이크 권한을 허용해 주세요.'
        : '음성 인식에 실패했어요. 직접 입력하거나 다시 시도해 주세요.';
    setVoiceMessage(`인식 실패 · ${reason}`);
  });

  useEffect(() => {
    void initializeBackend();
  }, []);

  async function initializeBackend() {
    if (!supabase) {
      setBackendMessage('Supabase 연결 설정이 필요해요. EAS 프로젝트의 preview 환경에 Project URL과 publishable key를 등록해 주세요.');
      setIsInitializing(false);
      return;
    }

    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;

      let currentUser = sessionData.session?.user;
      if (!currentUser) {
        const { data, error } = await supabase.auth.signInAnonymously();
        if (error) throw error;
        currentUser = data.user;
      }

      setUserId(currentUser.id);
      try {
        const storedFavorites = await AsyncStorage.getItem(favoritesStorageKey(currentUser.id));
        if (storedFavorites) {
          const parsedFavorites: unknown = JSON.parse(storedFavorites);
          if (Array.isArray(parsedFavorites)) {
            setFavorites(parsedFavorites.filter((item): item is string => typeof item === 'string').slice(0, MAX_FAVORITES));
          }
        }
      } catch {
        setFavorites([]);
      }
      await loadExistingGroup(currentUser.id);
    } catch (error) {
      setBackendMessage(`로그인 또는 그룹 정보를 불러오지 못했어요. ${getErrorMessage(error)}`);
    } finally {
      setIsInitializing(false);
    }
  }

  async function loadExistingGroup(currentUserId: string) {
    if (!supabase) return;

    const { data: membership, error: membershipError } = await supabase
      .from('group_members')
      .select('group_id, display_name')
      .eq('user_id', currentUserId)
      .order('joined_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (membershipError) throw membershipError;
    if (!membership) {
      setActiveGroup(null);
      setTasks([]);
      return;
    }

    const { data: group, error: groupError } = await supabase
      .from('groups')
      .select('id, name, owner_id')
      .eq('id', membership.group_id)
      .single();

    if (groupError) throw groupError;
    setActiveGroup(group as Group);
    setDisplayName(membership.display_name);
    await loadTasks(group.id);
  }

  async function loadTasks(groupId: string) {
    if (!supabase) return;

    setIsLoadingTasks(true);
    setBackendMessage('');
    try {
      const { data, error } = await supabase
        .from('tasks')
        .select('id, group_id, created_by, title, due_at, timezone, is_completed, completed_at, completed_by, created_at, deleted_at')
        .eq('group_id', groupId)
        .is('deleted_at', null)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setTasks((data ?? []) as Task[]);
    } catch (error) {
      setBackendMessage(`할 일 목록을 불러오지 못했어요. ${getErrorMessage(error)}`);
    } finally {
      setIsLoadingTasks(false);
    }
  }

  async function createGroup() {
    if (!supabase || !userId) return;

    const cleanGroupName = groupName.trim();
    const cleanDisplayName = displayName.trim();
    if (!cleanGroupName || !cleanDisplayName) {
      setBackendMessage('그룹 이름과 내 이름을 입력해 주세요.');
      return;
    }

    setIsCreatingGroup(true);
    setBackendMessage('');
    try {
      const { data: existingGroup, error: existingGroupError } = await supabase
        .from('groups')
        .select('id, name, owner_id')
        .eq('owner_id', userId)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      if (existingGroupError) throw existingGroupError;

      let group = existingGroup as Group | null;
      if (!group) {
        const { data, error } = await supabase
          .from('groups')
          .insert({ name: cleanGroupName, owner_id: userId })
          .select('id, name, owner_id')
          .single();

        if (error) throw error;
        group = data as Group;
      }

      const { data: existingMembership, error: membershipError } = await supabase
        .from('group_members')
        .select('group_id')
        .eq('group_id', group.id)
        .eq('user_id', userId)
        .maybeSingle();

      if (membershipError) throw membershipError;
      if (!existingMembership) {
        const { error: memberError } = await supabase
          .from('group_members')
          .insert({
            group_id: group.id,
            user_id: userId,
            display_name: cleanDisplayName,
            role: 'owner',
          });

        if (memberError) throw memberError;
      }

      setActiveGroup(group);
      setBackendMessage('그룹을 만들었어요. 이제 음성 메모를 저장할 수 있어요.');
      await loadTasks(group.id);
    } catch (error) {
      setBackendMessage(`그룹을 만들지 못했어요. ${getErrorMessage(error)}`);
    } finally {
      setIsCreatingGroup(false);
    }
  }

  async function saveTask() {
    if (!supabase || !userId || !activeGroup) return;

    const title = transcript.trim();
    if (!title) {
      setBackendMessage('저장할 문장을 먼저 말하거나 입력해 주세요.');
      return;
    }

    setIsSavingTask(true);
    setBackendMessage('');
    try {
      const { data, error } = await supabase
        .from('tasks')
        .insert({
          group_id: activeGroup.id,
          created_by: userId,
          title,
        })
        .select('id, group_id, created_by, title, due_at, timezone, is_completed, completed_at, completed_by, created_at, deleted_at')
        .single();

      if (error) throw error;
      setTasks((current) => [data as Task, ...current]);
      setTranscript('');
      setBackendMessage('그룹에 할 일을 저장했어요.');
    } catch (error) {
      setBackendMessage(`할 일을 저장하지 못했어요. ${getErrorMessage(error)}`);
    } finally {
      setIsSavingTask(false);
    }
  }

  async function toggleTask(task: Task) {
    if (!supabase || !userId || task.created_by !== userId) return;

    const nextCompleted = !task.is_completed;
    setUpdatingTaskId(task.id);
    setBackendMessage('');
    try {
      const { data, error } = await supabase
        .from('tasks')
        .update({
          is_completed: nextCompleted,
          completed_at: nextCompleted ? new Date().toISOString() : null,
          completed_by: nextCompleted ? userId : null,
        })
        .eq('id', task.id)
        .select('id, group_id, created_by, title, due_at, timezone, is_completed, completed_at, completed_by, created_at, deleted_at')
        .single();

      if (error) throw error;
      setTasks((current) => current.map((item) => item.id === task.id ? data as Task : item));
    } catch (error) {
      setBackendMessage(`완료 상태를 바꾸지 못했어요. ${getErrorMessage(error)}`);
    } finally {
      setUpdatingTaskId(null);
    }
  }

  function confirmDeleteTask(task: Task) {
    Alert.alert(
      '할 일을 목록에서 숨길까요?',
      '그룹원 모두의 목록에서 사라져요. 현재 앱에는 복구 기능이 없어요.',
      [
        { text: '취소', style: 'cancel' },
        { text: '숨기기', style: 'destructive', onPress: () => { void deleteTask(task); } },
      ],
    );
  }

  async function deleteTask(task: Task) {
    if (!supabase || !userId || task.created_by !== userId) return;

    setUpdatingTaskId(task.id);
    setBackendMessage('');
    try {
      const { data, error } = await supabase
        .from('tasks')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', task.id)
        .eq('created_by', userId)
        .is('deleted_at', null)
        .select('id')
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        throw new Error('작성자만 삭제할 수 있어요. 목록을 새로고침한 뒤 다시 확인해 주세요.');
      }

      setTasks((current) => current.filter((item) => item.id !== task.id));
      setBackendMessage('할 일을 그룹 목록에서 숨겼어요.');
    } catch (error) {
      setBackendMessage(`할 일을 숨기지 못했어요. ${getErrorMessage(error)}`);
    } finally {
      setUpdatingTaskId(null);
    }
  }

  async function createGroupInvite() {
    if (!supabase || !activeGroup || activeGroup.owner_id !== userId) return;

    setIsIssuingInvite(true);
    setBackendMessage('');
    try {
      const { data, error } = await supabase.rpc('create_group_invite', {
        p_group_id: activeGroup.id,
      });
      if (error) throw error;

      const invite = Array.isArray(data) ? data[0] : null;
      if (!invite || typeof invite.code !== 'string' || typeof invite.expires_at !== 'string') {
        throw new Error('초대 코드 응답을 확인하지 못했어요.');
      }

      setInviteCode(invite.code);
      setInviteExpiresAt(invite.expires_at);
      setBackendMessage('초대 코드를 만들었어요. 가족에게 코드를 알려 주세요.');
    } catch (error) {
      setBackendMessage(`초대 코드를 만들지 못했어요. ${getErrorMessage(error)}`);
    } finally {
      setIsIssuingInvite(false);
    }
  }

  function requestGroupInvite() {
    if (inviteCode) {
      Alert.alert(
        '새 초대 코드를 만들까요?',
        '새 코드를 만들면 이전 코드는 바로 사용할 수 없어요.',
        [
          { text: '취소', style: 'cancel' },
          { text: '새 코드 만들기', onPress: () => { void createGroupInvite(); } },
        ],
      );
      return;
    }
    void createGroupInvite();
  }

  async function joinGroupWithInvite() {
    if (!supabase || !userId) return;

    const code = inviteCodeInput.trim().toUpperCase();
    const cleanDisplayName = displayName.trim();
    if (!/^[0-9A-F]{16}$/.test(code)) {
      setBackendMessage('초대 코드를 확인해 주세요.');
      return;
    }
    if (!cleanDisplayName || cleanDisplayName.length > 30) {
      setBackendMessage('그룹에서 사용할 이름을 1~30자로 입력해 주세요.');
      return;
    }

    setIsJoiningGroup(true);
    setBackendMessage('');
    try {
      const { error } = await supabase.rpc('join_group_with_invite', {
        p_code: code,
        p_display_name: cleanDisplayName,
      });
      if (error) throw error;

      setInviteCodeInput('');
      await loadExistingGroup(userId);
      setBackendMessage('그룹에 참여했어요.');
    } catch (error) {
      const message = getErrorMessage(error);
      if (message.includes('INVITE_CODE_INVALID')) {
        setBackendMessage('초대 코드가 잘못됐거나 만료됐어요. 코드를 다시 확인해 주세요.');
      } else if (message.includes('ALREADY_IN_GROUP')) {
        setBackendMessage('이 계정은 이미 그룹에 참여하고 있어요.');
      } else {
        setBackendMessage(`그룹에 참여하지 못했어요. ${message}`);
      }
    } finally {
      setIsJoiningGroup(false);
    }
  }

  async function startListening() {
    setVoiceMessage('');
    try {
      const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!permission.granted) {
        setVoiceMessage('인식 실패 · 음성 입력을 사용하려면 마이크 권한을 허용해 주세요.');
        return;
      }
      if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
        setVoiceMessage('인식 실패 · 이 기기에서 사용할 수 있는 음성 인식 서비스가 없어요.');
        return;
      }
      setTranscript('');
      ExpoSpeechRecognitionModule.start({
        lang: 'ko-KR',
        interimResults: true,
        continuous: false,
      });
    } catch {
      setVoiceMessage('인식 실패 · 음성 인식을 시작하지 못했어요. 직접 입력해 주세요.');
    }
  }

  function stopListening() {
    ExpoSpeechRecognitionModule.stop();
  }

  function insertFavorite(phrase: string) {
    setTranscript(phrase);
    setVoiceMessage('즐겨찾기 문장을 넣었어요. 필요하면 수정해 보세요.');
  }

  async function toggleFavorite(phrase: string) {
    if (!userId) return;
    const isFavorite = favorites.includes(phrase);
    if (!isFavorite && favorites.length >= MAX_FAVORITES) {
      setBackendMessage('즐겨찾기는 최대 3개까지 저장할 수 있어요. 먼저 다른 문장의 즐겨찾기를 해제해 주세요.');
      return;
    }

    const nextFavorites = isFavorite
      ? favorites.filter((item) => item !== phrase)
      : [...favorites, phrase];
    setFavorites(nextFavorites);
    try {
      await AsyncStorage.setItem(favoritesStorageKey(userId), JSON.stringify(nextFavorites));
    } catch {
      setBackendMessage('즐겨찾기를 기기에 저장하지 못했어요. 다시 시도해 주세요.');
    }
  }

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <StatusBar barStyle="dark-content" />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.topbar}>
          <View style={styles.brandRow}>
            <View style={styles.logo}><Text style={styles.logoText}>m.</Text></View>
            <Text style={styles.brand}>memoa</Text>
          </View>
          <View style={styles.groupBadge}><View style={styles.groupDot} /><Text style={styles.groupText}>{activeGroup?.name ?? '그룹 설정'}</Text></View>
        </View>

        <View style={styles.intro}>
          <Text style={styles.eyebrow}>가족 할 일</Text>
          <Text style={styles.title}>말로 남기면,{ '\n' }함께 기억해요.</Text>
        </View>

        <View style={styles.voiceCard}>
          <View style={styles.voiceCardHead}>
            <View>
              <Text style={styles.cardLabel}>VOICE NOTE</Text>
            </View>
            <View style={[styles.liveBadge, isListening && styles.liveBadgeActive]}>
              <View style={[styles.liveDot, isListening && styles.liveDotActive]} />
              <Text style={[styles.liveText, isListening && styles.liveTextActive]}>{isListening ? '듣는 중' : '대기 중'}</Text>
            </View>
          </View>

          <View style={styles.micArea}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isListening ? '음성 인식 멈추기' : '음성으로 할 일 말하기'}
              onPress={isListening ? stopListening : startListening}
              style={({ pressed }) => [styles.micButton, isListening && styles.micButtonActive, pressed && styles.micPressed]}
            >
              <Text style={styles.micGlyph}>{isListening ? '■' : '⌁'}</Text>
            </Pressable>
            <Text style={styles.micHint}>{isListening ? '말씀을 마친 뒤 멈추기를 누르세요' : '눌러서 말하기'}</Text>
          </View>

          <View style={styles.statusLine} accessibilityLiveRegion="polite">
            <View style={[styles.statusDot, isListening && styles.statusDotActive]} />
            <Text style={styles.statusText}>{voiceMessage}</Text>
          </View>

          <View style={styles.divider} />
          <View style={styles.inputHeader}>
            <Text style={styles.inputLabel}>인식된 문장</Text>
            <Text style={styles.editHint}>눌러서 수정</Text>
          </View>
          <TextInput
            accessibilityLabel="인식된 문장 수정"
            style={styles.transcriptInput}
            value={transcript}
            onChangeText={setTranscript}
            placeholder="말한 내용이 여기에 표시돼요"
            placeholderTextColor="#9ba59b"
            multiline
            textAlignVertical="top"
            returnKeyType="default"
            maxLength={300}
          />
          <View style={styles.inputFooter}>
            <Text style={styles.charCount}>{transcript.length}자</Text>
            {transcript.length > 0 && (
              <Pressable onPress={() => { setTranscript(''); setBackendMessage(''); setVoiceMessage('문장을 지웠어요. 다시 말하거나 직접 입력해 주세요.'); }} accessibilityRole="button">
                <Text style={styles.clearText}>지우기</Text>
              </Pressable>
            )}
          </View>
          {activeGroup && (
            <Pressable
              accessibilityRole="button"
              disabled={!transcript.trim() || isSavingTask}
              onPress={saveTask}
              style={({ pressed }) => [styles.primaryButton, (!transcript.trim() || isSavingTask) && styles.buttonDisabled, pressed && styles.buttonPressed]}
            >
              <Text style={styles.primaryButtonText}>{isSavingTask ? '저장 중…' : '그룹에 할 일 저장'}</Text>
            </Pressable>
          )}
        </View>

        <View style={styles.examplesSection}>
          <View style={styles.sectionHead}>
            <Text style={styles.sectionTitle}>이렇게 말해 보세요</Text>
            <Text style={styles.sectionCaption}>즐겨찾기 최대 3개</Text>
          </View>
          {favorites.length > 0 ? (
            <View style={styles.exampleList}>
              {favorites.map((phrase) => (
                <Pressable key={phrase} style={styles.exampleRow} onPress={() => insertFavorite(phrase)} accessibilityRole="button">
                  <Text style={styles.exampleMark}>“</Text>
                  <Text style={styles.exampleText}>{phrase}</Text>
                  <Text style={styles.exampleArrow}>↗</Text>
                </Pressable>
              ))}
            </View>
          ) : (
            <Text style={styles.helperText}>그룹 할 일 옆의 ☆를 눌러 자주 쓰는 문장을 저장해 보세요.</Text>
          )}
        </View>

        <View style={styles.backendCard}>
          <View style={styles.sectionHead}>
            <Text style={styles.sectionTitle}>{activeGroup ? '그룹 할 일' : '그룹 설정'}</Text>
            {activeGroup && <Text style={styles.sectionCaption}>{displayName} · {tasks.length}개</Text>}
          </View>

          {isInitializing ? (
            <Text style={styles.helperText}>Supabase에 연결하고 있어요…</Text>
          ) : !supabase ? (
            <Text style={styles.helperText}>Supabase 연결 설정이 필요해요. EAS 프로젝트의 preview 환경에 Project URL과 publishable key를 등록해 주세요.</Text>
          ) : !userId ? (
            <>
              <Text style={styles.helperText}>익명 로그인 상태를 확인할 수 없어요. 네트워크를 확인하고 다시 연결해 주세요.</Text>
              {backendMessage ? <Text style={styles.backendMessage}>{backendMessage}</Text> : null}
              <Pressable
                accessibilityRole="button"
                disabled={isInitializing}
                onPress={() => { setIsInitializing(true); void initializeBackend(); }}
                style={({ pressed }) => [styles.primaryButton, isInitializing && styles.buttonDisabled, pressed && styles.buttonPressed]}
              >
                <Text style={styles.primaryButtonText}>{isInitializing ? '연결 중…' : '다시 연결'}</Text>
              </Pressable>
            </>
          ) : activeGroup ? (
            <>
              {activeGroup.owner_id === userId && (
                <View style={styles.invitePanel}>
                  <Text style={styles.sectionTitle}>가족 초대</Text>
                  <Text style={styles.helperText}>초대 코드는 7일간 유효해요. 새 코드를 만들면 기존 코드는 만료돼요.</Text>
                  {inviteCode ? (
                    <View style={styles.inviteCodeBox}>
                      <Text selectable style={styles.inviteCodeText}>{inviteCode}</Text>
                      <Text style={styles.inviteExpiryText}>길게 눌러 코드를 복사해 가족에게 보내세요.</Text>
                      <Text style={styles.inviteExpiryText}>
                        만료: {inviteExpiresAt ? new Date(inviteExpiresAt).toLocaleString('ko-KR') : ''}
                      </Text>
                    </View>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    disabled={isIssuingInvite}
                    onPress={requestGroupInvite}
                    style={({ pressed }) => [styles.secondaryButton, isIssuingInvite && styles.buttonDisabled, pressed && styles.buttonPressed]}
                  >
                    <Text style={styles.secondaryButtonText}>{isIssuingInvite ? '코드 만드는 중…' : inviteCode ? '새 초대 코드 만들기' : '초대 코드 만들기'}</Text>
                  </Pressable>
                </View>
              )}
              {backendMessage ? <Text style={styles.backendMessage}>{backendMessage}</Text> : null}
              {isLoadingTasks ? (
                <Text style={styles.helperText}>할 일을 불러오고 있어요…</Text>
              ) : tasks.length === 0 ? (
                <Text style={styles.helperText}>아직 할 일이 없어요. 위에서 첫 할 일을 말해 보세요.</Text>
              ) : (
                <View style={styles.taskList}>
                  {tasks.map((task) => (
                    <View key={task.id} style={styles.taskRow}>
                      <View style={[styles.taskMark, task.is_completed && styles.taskMarkDone]}>
                        <Text style={styles.taskMarkText}>{task.is_completed ? '✓' : '·'}</Text>
                      </View>
                      <View style={styles.taskCopy}>
                        <Text style={[styles.taskTitle, task.is_completed && styles.taskTitleDone]}>{task.title}</Text>
                        <Text style={styles.taskMeta}>
                          {task.due_at ? new Date(task.due_at).toLocaleString('ko-KR') : '알림 시간 설정 전'}
                          {task.created_by === userId ? ' · 내가 등록' : ''}
                        </Text>
                      </View>
                      <View style={styles.taskActions}>
                        {task.created_by === userId && (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={task.is_completed ? '완료 취소' : '할 일 완료'}
                            disabled={updatingTaskId === task.id}
                            onPress={() => { void toggleTask(task); }}
                            style={({ pressed }) => [styles.completeButton, updatingTaskId === task.id && styles.buttonDisabled, pressed && styles.buttonPressed]}
                          >
                            <Text style={styles.completeButtonText}>{updatingTaskId === task.id ? '…' : task.is_completed ? '취소' : '완료'}</Text>
                          </Pressable>
                        )}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={favorites.includes(task.title) ? '즐겨찾기 해제' : '문장 즐겨찾기'}
                          onPress={() => { void toggleFavorite(task.title); }}
                          style={({ pressed }) => [styles.favoriteButton, favorites.includes(task.title) && styles.favoriteButtonActive, pressed && styles.buttonPressed]}
                        >
                          <Text style={[styles.favoriteButtonText, favorites.includes(task.title) && styles.favoriteButtonTextActive]}>{favorites.includes(task.title) ? '★' : '☆'}</Text>
                        </Pressable>
                        {task.created_by === userId && (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="할 일 삭제 메뉴"
                            disabled={updatingTaskId === task.id}
                            onPress={() => confirmDeleteTask(task)}
                            style={({ pressed }) => [styles.deleteMenuButton, updatingTaskId === task.id && styles.buttonDisabled, pressed && styles.buttonPressed]}
                          >
                            <Text style={styles.deleteMenuButtonText}>{updatingTaskId === task.id ? '…' : '⋮'}</Text>
                          </Pressable>
                        )}
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </>
          ) : (
            <>
              <Text style={styles.helperText}>익명 계정으로 로그인했어요. 먼저 내 그룹을 만들면 할 일을 저장할 수 있어요.</Text>
              <TextInput
                accessibilityLabel="그룹 이름"
                style={styles.formInput}
                value={groupName}
                onChangeText={setGroupName}
                placeholder="그룹 이름"
                placeholderTextColor="#9ba59b"
                maxLength={40}
              />
              <TextInput
                accessibilityLabel="내 이름"
                style={styles.formInput}
                value={displayName}
                onChangeText={setDisplayName}
                placeholder="그룹에서 사용할 내 이름"
                placeholderTextColor="#9ba59b"
                maxLength={30}
              />
              <Pressable
                accessibilityRole="button"
                disabled={isCreatingGroup}
                onPress={createGroup}
                style={({ pressed }) => [styles.primaryButton, isCreatingGroup && styles.buttonDisabled, pressed && styles.buttonPressed]}
              >
                <Text style={styles.primaryButtonText}>{isCreatingGroup ? '그룹 만드는 중…' : '내 그룹 만들기'}</Text>
              </Pressable>
              <View style={styles.formDivider} />
              <Text style={styles.sectionTitle}>초대 코드로 참여</Text>
              <Text style={styles.helperText}>가족에게 받은 16자리 코드를 입력해 주세요.</Text>
              <TextInput
                accessibilityLabel="그룹 초대 코드"
                style={styles.formInput}
                value={inviteCodeInput}
                onChangeText={(value) => setInviteCodeInput(value.toUpperCase().replace(/[^0-9A-F]/g, '').slice(0, 16))}
                placeholder="초대 코드"
                placeholderTextColor="#9ba59b"
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={16}
              />
              <Pressable
                accessibilityRole="button"
                disabled={isJoiningGroup}
                onPress={() => { void joinGroupWithInvite(); }}
                style={({ pressed }) => [styles.secondaryButton, isJoiningGroup && styles.buttonDisabled, pressed && styles.buttonPressed]}
              >
                <Text style={styles.secondaryButtonText}>{isJoiningGroup ? '참여 중…' : '초대 코드로 그룹 참여'}</Text>
              </Pressable>
              {backendMessage ? <Text style={styles.backendMessage}>{backendMessage}</Text> : null}
            </>
          )}
        </View>

        <View style={styles.nextStep}>
          <View style={styles.nextIcon}><Text style={styles.nextIconText}>↗</Text></View>
          <View style={styles.nextCopy}>
            <Text style={styles.nextTitle}>다음에 연결할 기능</Text>
            <Text style={styles.nextDescription}>초대 코드 · 시간 추출 · 그룹 푸시</Text>
          </View>
          <Text style={styles.nextStatus}>준비 중</Text>
        </View>

        <Text style={styles.footer}>음성 인식은 Android 기기의 음성 서비스에서 처리돼요.</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f5f7f3' },
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 22, paddingTop: 18, paddingBottom: 42 },
  topbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  logo: { width: 34, height: 34, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: '#d8ef74' },
  logoText: { color: '#20362a', fontSize: 17, fontWeight: '900', letterSpacing: -2 },
  brand: { color: '#243229', fontSize: 19, fontWeight: '800', letterSpacing: -1 },
  groupBadge: { maxWidth: 180, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 11, paddingVertical: 7, backgroundColor: '#e9eee8', borderRadius: 99 },
  groupDot: { width: 6, height: 6, borderRadius: 4, backgroundColor: '#47825e' },
  groupText: { color: '#526356', fontSize: 11, fontWeight: '600', flexShrink: 1 },
  intro: { marginBottom: 22 },
  eyebrow: { color: '#39724f', fontSize: 12, fontWeight: '700', marginBottom: 10, letterSpacing: 1.2 },
  title: { color: '#1e2b23', fontSize: 34, fontWeight: '800', lineHeight: 43, letterSpacing: -1.2 },
  subtitle: { color: '#718075', fontSize: 13, lineHeight: 21, marginTop: 11 },
  voiceCard: { padding: 19, borderRadius: 22, backgroundColor: '#fff', borderWidth: 1, borderColor: '#e8ece7', shadowColor: '#20342a', shadowOpacity: 0.055, shadowRadius: 16, shadowOffset: { width: 0, height: 7 }, elevation: 2 },
  voiceCardHead: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  cardLabel: { color: '#829086', fontSize: 9, fontWeight: '700', letterSpacing: 1.4 },
    liveBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#f1f4f1', paddingHorizontal: 9, paddingVertical: 6, borderRadius: 99 },
  liveBadgeActive: { backgroundColor: '#e4f4e9' },
  liveDot: { width: 6, height: 6, borderRadius: 4, backgroundColor: '#9ba69d' },
  liveDotActive: { backgroundColor: '#2c9959' },
  liveText: { color: '#748077', fontSize: 10, fontWeight: '600' },
  liveTextActive: { color: '#2b7548' },
  micArea: { alignItems: 'center', paddingTop: 24, paddingBottom: 17 },
  micButton: { width: 140, height: 105, borderRadius: 28, backgroundColor: '#226b48', alignItems: 'center', justifyContent: 'center', shadowColor: '#226b48', shadowOpacity: 0.2, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 4 },
  micButtonActive: { backgroundColor: '#c95048', shadowColor: '#c95048' },
  micPressed: { opacity: 0.82, transform: [{ scale: 0.97 }] },
  micGlyph: { color: '#fff', fontSize: 29, fontWeight: '700' },
  micHint: { color: '#728075', fontSize: 11, marginTop: 10 },
  statusLine: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 9, backgroundColor: '#f5f8f4' },
  statusDot: { width: 6, height: 6, borderRadius: 4, backgroundColor: '#93a296' },
  statusDotActive: { backgroundColor: '#3a9c61' },
  statusText: { flex: 1, color: '#68766b', fontSize: 10, lineHeight: 15 },
  divider: { height: 1, backgroundColor: '#edf0ec', marginTop: 17, marginBottom: 15 },
  inputHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  inputLabel: { color: '#36453a', fontSize: 11, fontWeight: '700' },
  editHint: { color: '#939e94', fontSize: 10 },
  transcriptInput: { minHeight: 82, maxHeight: 150, color: '#26352b', backgroundColor: '#fafbf9', borderColor: '#edf0eb', borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, fontSize: 14, lineHeight: 21 },
  inputFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 7, minHeight: 20 },
  charCount: { color: '#9aa39b', fontSize: 10 },
  clearText: { color: '#52765d', fontSize: 10, fontWeight: '600', paddingVertical: 4, paddingHorizontal: 8 },
  primaryButton: { minHeight: 46, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, borderRadius: 12, backgroundColor: '#226b48', marginTop: 12 },
  primaryButtonText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  buttonDisabled: { opacity: 0.5 },
  buttonPressed: { opacity: 0.82 },
  examplesSection: { marginTop: 25 },
  sectionHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 10 },
  sectionTitle: { color: '#344238', fontSize: 13, fontWeight: '700' },
  sectionCaption: { color: '#97a097', fontSize: 9 },
  exampleList: { gap: 8 },
  exampleRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#eaf0e9', borderRadius: 12, paddingHorizontal: 12 },
  exampleMark: { color: '#7e9a83', fontSize: 21, fontWeight: '700', lineHeight: 25 },
  exampleText: { flex: 1, color: '#445448', fontSize: 11, fontWeight: '500' },
  exampleArrow: { color: '#849586', fontSize: 13 },
  backendCard: { marginTop: 22, padding: 16, borderRadius: 18, backgroundColor: '#fff', borderWidth: 1, borderColor: '#e8ece7' },
  invitePanel: { marginBottom: 14, padding: 12, borderRadius: 12, backgroundColor: '#f5f8f4' },
  inviteCodeBox: { alignItems: 'center', marginTop: 8, marginBottom: 4, paddingVertical: 10, borderRadius: 10, backgroundColor: '#fff', borderWidth: 1, borderColor: '#e3eae2' },
  inviteCodeText: { color: '#203a2c', fontSize: 20, fontWeight: '800', letterSpacing: 2 },
  inviteExpiryText: { color: '#829086', fontSize: 9, marginTop: 5 },
  secondaryButton: { minHeight: 42, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, borderRadius: 11, backgroundColor: '#e7efe8', marginTop: 8 },
  secondaryButtonText: { color: '#39724f', fontSize: 11, fontWeight: '700' },
  formDivider: { height: 1, backgroundColor: '#edf0ec', marginTop: 18, marginBottom: 15 },
  helperText: { color: '#718075', fontSize: 11, lineHeight: 17, marginBottom: 10 },
  backendMessage: { color: '#39724f', fontSize: 10, lineHeight: 15, marginBottom: 10 },
  formInput: { minHeight: 44, color: '#26352b', backgroundColor: '#fafbf9', borderColor: '#edf0eb', borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 9, fontSize: 12, marginTop: 8 },
  taskList: { gap: 9 },
  taskRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 10, paddingHorizontal: 9, borderRadius: 11, backgroundColor: '#f7f9f6' },
  taskMark: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center', borderRadius: 7, backgroundColor: '#e7efe8' },
  taskMarkDone: { backgroundColor: '#226b48' },
  taskMarkText: { color: '#226b48', fontSize: 15, fontWeight: '800' },
  taskCopy: { flex: 1, minWidth: 0 },
  taskTitle: { color: '#344238', fontSize: 12, fontWeight: '600' },
  taskTitleDone: { color: '#87928a', textDecorationLine: 'line-through' },
  taskMeta: { color: '#97a097', fontSize: 9, marginTop: 4 },
  taskActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  completeButton: { minHeight: 32, minWidth: 46, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, borderRadius: 9, backgroundColor: '#e7efe8' },
  completeButtonText: { color: '#39724f', fontSize: 10, fontWeight: '700' },
  favoriteButton: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 9, backgroundColor: '#f0f3ef' },
  favoriteButtonActive: { backgroundColor: '#f8f0d8' },
  favoriteButtonText: { color: '#77847a', fontSize: 17 },
  favoriteButtonTextActive: { color: '#b37c12' },
  deleteMenuButton: { width: 28, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 9, backgroundColor: '#f0f3ef' },
  deleteMenuButtonText: { color: '#69766d', fontSize: 18, fontWeight: '700', lineHeight: 20 },
  nextStep: { flexDirection: 'row', alignItems: 'center', gap: 11, marginTop: 22, padding: 13, borderRadius: 14, backgroundColor: '#203a2c' },
  nextIcon: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: '#355b43' },
  nextIconText: { color: '#d8ef74', fontSize: 15, fontWeight: '700' },
  nextCopy: { flex: 1 },
  nextTitle: { color: '#f2f7f2', fontSize: 11, fontWeight: '600' },
  nextDescription: { color: '#a8b9ac', fontSize: 9, marginTop: 3 },
  nextStatus: { color: '#d8ef74', fontSize: 9, fontWeight: '600' },
  footer: { textAlign: 'center', color: '#99a39b', fontSize: 9, marginTop: 20 },
});
